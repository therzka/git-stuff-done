import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTypeScript } from './helpers/load-typescript.mjs';

// Keep the real route and storage tests separate; these responses control request timing.
async function session(responses) {
  const { LogSession } = loadTypeScript('src/lib/logSession.ts');
  const states = [];
  const doc = new LogSession('2026-11-30', (state) => states.push({ ...state }), async (...args) => {
    const next = responses.shift();
    assert.ok(next, 'unexpected network request');
    return typeof next === 'function' ? next(...args) : Response.json(next);
  });
  await doc.load();
  return { doc, states };
}

test('a concurrent append is merged with pending typing and retried without losing either', async () => {
  const { doc, states } = await session([
    { content: 'Notes\n' },
    () => Response.json({ content: 'Notes\n\n- [Recap](https://example.invalid/recap)\n' }, { status: 409 }),
    (_url, options) => {
      const body = JSON.parse(options.body);
      assert.equal(body.baseContent, 'Notes\n\n- [Recap](https://example.invalid/recap)\n');
      assert.equal(body.content, 'Notes plus draft\n\n- [Recap](https://example.invalid/recap)\n');
      return Response.json({ content: body.content });
    },
  ]);
  doc.edit('Notes plus draft');
  assert.equal(await doc.save(), true);
  assert.equal(states.at(-1).content, 'Notes plus draft\n\n- [Recap](https://example.invalid/recap)\n');
  assert.equal(states.at(-1).status, 'saved');
});

test('external append refresh preserves a dirty draft and exposes the new link', async () => {
  const { doc, states } = await session([
    { content: 'Notes\n' },
    { content: 'Notes\n\n- [Recap](https://example.invalid/recap)\n' },
    (_url, options) => Response.json({ content: JSON.parse(options.body).content }),
  ]);
  doc.edit('Pending typing');
  await doc.refresh(new AbortController().signal);
  assert.equal(states.at(-1).content, 'Pending typing\n\n- [Recap](https://example.invalid/recap)\n');
  await doc.save();
  assert.equal(states.at(-1).status, 'saved');
});

test('incompatible external edits report a conflict and retain the draft', async () => {
  const { doc, states } = await session([
    { content: 'Notes' },
    () => Response.json({ content: 'Other editor replaced notes' }, { status: 409 }),
  ]);
  doc.edit('My pending draft');
  assert.equal(await doc.save(), false);
  assert.equal(states.at(-1).content, 'My pending draft');
  assert.equal(states.at(-1).status, 'unsaved');
  assert.match(states.at(-1).error, /changed/i);
});

test('typing during an in-flight save is persisted by a serialized follow-up save', async () => {
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const { doc, states } = await session([
    { content: 'Notes' },
    () => pending,
    (_url, options) => {
      const body = JSON.parse(options.body);
      assert.equal(body.baseContent, 'First edit');
      assert.equal(body.content, 'Second edit');
      return Response.json({ content: body.content });
    },
  ]);
  doc.edit('First edit');
  const save = doc.save();
  doc.edit('Second edit');
  release(Response.json({ content: 'First edit' }));
  await save;
  assert.equal(states.at(-1).content, 'Second edit');
  assert.equal(states.at(-1).status, 'saved');
});

test('a failed HTTP save never reports Saved', async () => {
  const { doc, states } = await session([
    { content: 'Notes' },
    () => Response.json({ error: 'Disk unavailable' }, { status: 500 }),
  ]);
  doc.edit('Pending');
  assert.equal(await doc.save(), false);
  assert.equal(states.at(-1).status, 'unsaved');
  assert.match(states.at(-1).error, /Disk unavailable/);
});

test('an image placeholder introduced during a save is not persisted by the follow-up', async () => {
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const { doc, states } = await session([{ content: 'Notes' }, () => pending]);
  doc.edit('First edit');
  const save = doc.save();
  doc.edit('First edit with uploading image', false);
  release(Response.json({ content: 'First edit' }));
  assert.equal(await save, false);
  assert.equal(states.at(-1).content, 'First edit with uploading image');
  assert.equal(states.at(-1).status, 'unsaved');
});

test('a late refresh cannot replace a newer acknowledged save', async () => {
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const { doc, states } = await session([
    { content: 'Notes' },
    () => pending,
    (_url, options) => Response.json({ content: JSON.parse(options.body).content }),
  ]);
  const refresh = doc.refresh(new AbortController().signal);
  doc.edit('New saved notes');
  await doc.save();
  release(Response.json({ content: 'Notes' }));
  await refresh;
  assert.equal(states.at(-1).content, 'New saved notes');
  assert.equal(states.at(-1).status, 'saved');
});
