export function normalizeSlackChannel(channel: string): string {
  return channel.trim().replace(/^#/, "").trim().toLowerCase();
}
