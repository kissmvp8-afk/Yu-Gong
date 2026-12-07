import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile, copyFile, mkdir, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const read = async name => JSON.parse(await readFile(new URL(name, import.meta.url), 'utf8'));
const cards = await read('cards.json');
const cases = await read('casebook.json');
const kinds = ['role', 'development', 'research'];
const sha = value => createHash('sha256').update(value).digest('hex');
const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']'
  : value !== null && typeof value === 'object'
    ? '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}'
    : JSON.stringify(value);

test('three synthetic knowledge cards have unique keys and the minimum metadata', () => {
  assert.deepEqual(cards.map(c => c.type), kinds);
  assert.equal(new Set(cards.map(c => c.id)).size, 3);
  for (const card of cards) {
    assert.equal(card.revision, 1);
    assert.equal(card.visibility, 'synthetic');
    for (const key of ['title', 'useWhen', 'avoidWhen', 'input', 'output', 'boundary', 'evidence']) {
      assert.ok(typeof card[key] === 'string' && card[key].trim(), card.id + ':' + key);
    }
  }
});

test('six paired scenarios reference real fixture cards and separate task from answer', () => {
  assert.equal(cases.length, 6);
  assert.equal(new Set(cases.map(c => c.id)).size, cases.length);
  assert.equal(new Set(cases.map(c => c.task)).size, cases.length);
  for (const card of cards) {
    const pair = cases.filter(c => c.corpusId === card.id);
    assert.deepEqual(pair.map(c => c.kind), ['正例', '反例']);
    assert.notEqual(pair[0].decision, pair[1].decision);
    assert.ok(pair.every(c => c.task && c.decision && c.requiredEvidence));
  }
});

test('sample cards round-trip through the unchanged format-1 checker and index builder', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'yu-gong-fixture-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  await copyFile(new URL('../../build-index.mjs', import.meta.url), join(tmp, 'build-index.mjs'));
  await mkdir(join(tmp, 'modules'));
  const expected = new Map();
  for (const card of cards) {
    const payload = { format: 1, name: card.title, summary: card.useWhen, tags: [card.type],
      criteria: [card.boundary], files: { 'card.json': Buffer.from(JSON.stringify(card)).toString('base64') } };
    const id = 'm-' + sha(canonical(payload)).slice(0, 16);
    const file = 'modules/' + id + '.json';
    const raw = JSON.stringify({ ...payload, id }) + '\n';
    await writeFile(join(tmp, file), raw);
    expected.set(id, { path: file, digest: sha(raw), payload: card });
  }
  for (const args of [['--check'], []]) {
    const run = spawnSync(process.execPath, [join(tmp, 'build-index.mjs'), ...args], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.error?.message ?? run.stderr);
  }
  const index = JSON.parse(await readFile(join(tmp, 'index.json'), 'utf8'));
  assert.equal(index.format, 1);
  assert.equal(index.modules.length, expected.size);
  for (const entry of index.modules) {
    const want = expected.get(entry.id);
    assert.ok(want, entry.id);
    assert.equal(entry.path, want.path);
    assert.equal(entry.sha256, want.digest);
    const file = JSON.parse(await readFile(join(tmp, entry.path), 'utf8'));
    assert.deepEqual(JSON.parse(Buffer.from(file.files['card.json'], 'base64').toString()), want.payload);
  }
});
