export type LogState = {
  content: string;
  status: 'idle' | 'unsaved' | 'saving' | 'saved';
  error: string | null;
  loaded: boolean;
};

function mergeAppend(base: string, draft: string, remote: string): string | null {
  if (draft === base || draft === remote) return remote;
  if (remote === base) return draft;
  if (!remote.startsWith(base)) return null;
  const suffix = remote.slice(base.length).replace(/^\n+/, '');
  const separator = !draft || draft.endsWith('\n\n') ? '' : draft.endsWith('\n') ? '\n' : '\n\n';
  return `${draft}${separator}${suffix}`;
}

/** One editor/date, with serialized conditional saves and append-only reconciliation. */
export class LogSession {
  private base = '';
  private state: LogState = { content: '', status: 'idle', error: null, loaded: false };
  private saving: Promise<boolean> | null = null;
  private saveable = true;

  constructor(
    private readonly date: string,
    private readonly onChange: (state: LogState) => void,
    private readonly request: typeof fetch = (input, init) => fetch(input, init),
  ) {}

  private emit(change: Partial<LogState>) {
    this.state = { ...this.state, ...change };
    this.onChange(this.state);
  }

  async load(signal?: AbortSignal): Promise<void> {
    try {
      const response = await this.request(`/api/log?date=${this.date}`, { signal, cache: 'no-store' });
      const data = await response.json();
      if (!response.ok || typeof data.content !== 'string') throw new Error(data.error || 'Failed to load log');
      this.base = data.content;
      this.emit({ content: data.content, loaded: true, error: null });
    } catch (error) {
      if (signal?.aborted) return;
      this.emit({ error: error instanceof Error ? error.message : 'Failed to load log' });
    }
  }

  edit(content: string, saveable = true): void {
    this.saveable = saveable;
    if (this.state.loaded) this.emit({ content, status: 'unsaved' });
  }

  save(): Promise<boolean> {
    if (!this.state.loaded) return Promise.resolve(false);
    if (this.saving) return this.saving;
    this.saving = this.persist().finally(() => { this.saving = null; });
    return this.saving;
  }

  private async persist(): Promise<boolean> {
    try {
      for (let attempt = 0; attempt < 5; attempt++) {
        if (!this.saveable) {
          this.emit({ status: 'unsaved' });
          return false;
        }
        const content = this.state.content;
        if (content === this.base) {
          this.emit({ status: 'saved', error: null });
          return true;
        }
        this.emit({ status: 'saving' });
        const response = await this.request('/api/log', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ date: this.date, content, baseContent: this.base }),
        });
        const data = await response.json();
        if (response.status === 409 && typeof data.content === 'string') {
          this.reconcile(data.content);
          continue;
        }
        if (!response.ok || typeof data.content !== 'string') throw new Error(data.error || 'Failed to save log');
        this.base = data.content;
        // Typing that happened during the request is saved on the next iteration.
        if (this.state.content === content) this.emit({ content: data.content });
      }
      if (this.state.content !== this.base) throw new Error('The log is changing quickly. Your edits are unsaved; retry shortly.');
      this.emit({ status: 'saved', error: null });
      return true;
    } catch (error) {
      this.emit({ status: 'unsaved', error: error instanceof Error ? error.message : 'Failed to save log' });
      return false;
    }
  }

  private reconcile(remote: string): void {
    const merged = mergeAppend(this.base, this.state.content, remote);
    if (merged === null) throw new Error('The log changed elsewhere. Your draft is still in the editor; copy it before reloading to reconcile the changes.');
    this.base = remote;
    this.emit({ content: merged, status: merged === remote ? 'saved' : 'unsaved', error: null });
  }

  async refresh(signal: AbortSignal): Promise<boolean> {
    if (!this.state.loaded || this.saving || !this.saveable) return false;
    const base = this.base;
    try {
      const response = await this.request(`/api/log?date=${this.date}`, { signal, cache: 'no-store' });
      const data = await response.json();
      if (!response.ok || typeof data.content !== 'string') throw new Error(data.error || 'Failed to refresh log');
      if (signal.aborted || this.saving || this.base !== base || !this.saveable) return false;
      this.reconcile(data.content);
      return true;
    } catch (error) {
      if (!signal.aborted) this.emit({ error: error instanceof Error ? error.message : 'Failed to refresh log' });
      return false;
    }
  }
}
