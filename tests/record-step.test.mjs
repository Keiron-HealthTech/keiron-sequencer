import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { run } from '../scripts/record.mjs';
import { caseSource, normalizeDescription, textSource } from '../scripts/lib/harvest.mjs';
import { markers, textEdges } from '../scripts/lib/next/text.mjs';
import { validateRecord } from '../scripts/lib/record.mjs';
import { carryPackAnswers, nextDescription, ordersOf, ownCommits, priorFindingsFor, translate } from '../scripts/lib/record-step.mjs';
import { fakeLinearStore } from './helpers/fake-linear.mjs';
import { makeRepo, tempDir } from './helpers/git-sandbox.mjs';
import { gates } from './helpers/gate-text.mjs';
import { guardNetwork } from './helpers/no-network.mjs';

guardNetwork();

const SLUG = 'abc123abc123';
const KEY = 'lin_api_0123456789abcdef0123456789abcdef';
const CARD = 'ABC-2';
const NOW = new Date('2026-12-02T15:00:00.000Z');
const PATCH = 'app/00002-existing.patch';

// main, then a stacked base card's commit, then the card's two commits.
function repoWithCard({ belowOther = false } = {}) {
  const repo = makeRepo();
  repo.git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  const commit = (file, text, subject) => {
    mkdirSync(join(repo.dir, file, '..'), { recursive: true });
    writeFileSync(join(repo.dir, file), text);
    repo.git(['add', '-A']);
    repo.git(['commit', '-q', '-m', subject]);
    return repo.git(['rev-parse', 'HEAD']).trim();
  };
  if (belowOther) commit('src/early.js', 'export const early = 1\n', 'feat: an early piece (ABC-2)');
  const base = commit('src/base.js', 'export const base = 1\n', 'feat: the stacked base (ABC-1)');
  commit('src/thing.js', 'export const thing = 1\n', 'feat: build the thing (ABC-2)');
  commit('src/thing.spec.js', 'test(1)\ntest(2)\n', 'test: cover the thing [ABC-2]');
  return { ...repo, base };
}

test('ownCommits takes the tip commits that carry the key and starts at the stacked base', () => {
  const repo = repoWithCard();
  try {
    const c = ownCommits(repo.git, { cwd: repo.dir, head: 'HEAD', bound: 'origin/main', card: CARD });
    assert.equal(c.from, repo.base);
    assert.deepEqual(c.commits.map(x => x.subject), ['test: cover the thing [ABC-2]', 'feat: build the thing (ABC-2)']);
    assert.equal(c.chosenBy, 'subject');
  } finally {
    repo.dispose();
  }
});

test('ownCommits refuses a card commit below another card\'s commit, and a tip with no card commit', () => {
  const repo = repoWithCard({ belowOther: true });
  try {
    assert.throws(() => ownCommits(repo.git, { cwd: repo.dir, head: 'HEAD', bound: 'origin/main', card: CARD }), /sits below .* pass --from/);
    assert.throws(() => ownCommits(repo.git, { cwd: repo.dir, head: 'HEAD', bound: 'origin/main', card: 'ABC-9' }), /no commit at the tip/);
    const c = ownCommits(repo.git, { cwd: repo.dir, head: 'HEAD', bound: 'origin/main', card: CARD, from: repo.base });
    assert.equal(c.chosenBy, 'from');
    assert.equal(c.commits.length, 2);
  } finally {
    repo.dispose();
  }
});

test('an answered pack question is carried as a decision unless the session wrote it or reopened it', () => {
  const answers = [{ id: 'q1', outcome: 'Keep rows 90 days' }, { id: 'q2', outcome: 'Use startedAt.' }];
  const notes = { decisions: [{ text: 'Use startedAt, the indexed column.', ref: 'pack:ABC-2#q2' }], openDecisions: [], findings: [] };
  const r = carryPackAnswers(notes, { card: CARD, answers });
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.carried, ['q1']);
  assert.deepEqual(r.notes.decisions.map(d => d.text), ['Use startedAt, the indexed column.', 'Keep rows 90 days.']);
  assert.deepEqual(r.notes.packAnswers, [{ id: 'q1', now: 'd2' }, { id: 'q2', now: 'd1' }]);
  const reopened = carryPackAnswers({ ...notes, openDecisions: [{ text: 'x', impact: 'design' }], packAnswers: [{ id: 'q1', now: 'o1', reopened: 'the user reopened it' }] }, { card: CARD, answers });
  assert.deepEqual(reopened.errors, []);
  assert.deepEqual(reopened.carried, []);
});

test('a previous finding no longer stated needs an outcome; a record the step wrote keeps the outcomes it carried', () => {
  const live = { origin: 'thin-spike', findings: [{ kind: 'risk', text: 'old risk', ref: 'linear:ABC-2' }], priorFindings: [] };
  assert.match(priorFindingsFor(live, { findings: [], priorFindings: [] }).errors[0], /old risk/);
  assert.deepEqual(priorFindingsFor(live, { findings: [live.findings[0]], priorFindings: [] }), { priorFindings: [], errors: [] });
  const built = { origin: 'existing-pr', findings: [], priorFindings: [{ text: 'gone', outcome: 'resolved', ref: 'linear:ABC-2' }] };
  assert.deepEqual(priorFindingsFor(built, { findings: [], priorFindings: [] }).priorFindings, built.priorFindings);
});

test('translate reuses a translation of the same text under another id, and lists what has none', () => {
  const record = { cases: [{ given: 'g', when: 'w', then: 't' }], decisions: [{ text: 'd one' }, { text: 'd two' }], openDecisions: [] };
  const current = { d7: { source: textSource({ text: 'd one' }), es: 'd uno' } };
  const t = translate(record, [{ kind: 'case', index: 0, es: 'caso' }], current);
  assert.deepEqual(t.cardNotes, { c1: { source: caseSource(record.cases[0]), es: 'caso' }, d1: { source: textSource({ text: 'd one' }), es: 'd uno' } });
  assert.deepEqual(t.missing.map(m => m.id), ['d2']);
});

test('translate refuses a note that states an order, given or reused: only the order section may hold one', () => {
  const record = { cases: [], decisions: [{ text: 'split' }, { text: 'keep' }], openDecisions: [] };
  const current = { d1: { source: textSource({ text: 'split' }), es: 'La otra mitad sale después de ABC-4 y ABC-9.' } };
  const t = translate(record, [{ kind: 'decision', index: 1, es: 'Esta parte necesita ABC-4.' }], current);
  assert.deepEqual(t.cardNotes, {});
  assert.deepEqual(t.missing.map(m => [m.id, m.reason]), [
    ['d1', 'its es states an order ("sale después de ABC-4 y ABC-9"), which only the order section may hold: reword it without sale después de, usa el contrato de, depende de, espera a, necesita, bloquea, habilita or gates:'],
    ['d2', 'its es states an order ("necesita ABC-4"), which only the order section may hold: reword it without sale después de, usa el contrato de, depende de, espera a, necesita, bloquea, habilita or gates:'],
  ]);
  assert.deepEqual(translate(record, [{ kind: 'decision', index: 1, es: 'No necesita ABC-4.' }], { d1: { ...current.d1, es: 'Dividir la tarjeta.' } }).missing, []);
});

test('ordersOf reads the order notes as Linear stores them, without their escapes', () => {
  const block = '+++ Notas del agente\n\n**Decisiones**\n\n* **d1.** x\n\n**Orden con otras tarjetas**\n\n* **ABC-1.** Sale después de ABC-1: no necesita su código.\n* **ABC-3.** Lee deal.id y crm\\_logs.\n\n+++';
  assert.deepEqual(ordersOf(block), [
    { card: 'ABC-1', es: 'Sale después de ABC-1: no necesita su código.' },
    { card: 'ABC-3', es: 'Lee deal.id y crm_logs.' },
  ]);
});

test('an order line whose key Linear turned into a link is kept and written back in the standard form', () => {
  const url = 'https://linear.app/x/issue/ABC-1/web';
  const current = `Texto.\n\n+++ Notas del agente\n\n**Orden con otras tarjetas**\n\n* [ABC-1](${url})**.** Sale después de [ABC-1](${url}): no necesita su código.\n\n+++`;
  const d = nextDescription(current, { card: 'ABC-2', cases: [], decisions: [], openDecisions: [], findings: [] }, {});
  assert.match(d.block, /- \*\*ABC-1\.\*\* Sale después de ABC-1: no necesita su código\./);
  assert.deepEqual(d.warnings, []);
  assert.deepEqual(markers(d.description, 'ABC-2').after, ['ABC-1']);
});

test('an order section line that is no order line is named, since rewriting the notes drops it', () => {
  const current = 'Texto.\n\n+++ Notas del agente\n\n**Orden con otras tarjetas**\n\n* **ABC-1.** Sale después de ABC-1: no necesita su código.\n* ABC-3 va primero.\n\n+++';
  const d = nextDescription(current, { card: 'ABC-2', cases: [], decisions: [], openDecisions: [], findings: [] }, {});
  assert.deepEqual(d.warnings, [
    'a line under Orden con otras tarjetas in ABC-2\'s agent notes is not "- **KEY.** text", so this write drops it: "* ABC-3 va primero." '
      + 'Put it back in Linear in that form, keyed on the other card',
  ]);
});

test('an order note about a third card is kept as it is and named for rewording; the gate line harvest wrote is not', () => {
  const third = 'ABC-5 no depende de ABC-2: lee solo la tabla vieja. La otra mitad (ABC-6) sale después de ABC-2 y ABC-9.';
  const current = `Texto.\n\n+++ Notas del agente\n\n**Orden con otras tarjetas**\n\n* **ABC-1.** Sale después de ABC-1: no necesita su código.\n* **ABC-5.** ${third}\n\n+++`;
  const record = { card: 'ABC-2', cases: [], decisions: [], openDecisions: [], findings: [] };
  const d = nextDescription(current, record, {});
  assert.match(d.block, /\* \*\*ABC-5\.\*\* ABC-5 no depende|- \*\*ABC-5\.\*\* ABC-5 no depende/);
  assert.deepEqual(d.warnings, [
    'the order note on ABC-5 in ABC-2\'s agent notes names ABC-6, ABC-9, which is neither ABC-2 nor ABC-5 and uses an order phrase next reads '
      + '("sale después de ABC-2 y ABC-9"): reword it in Linear and in its harvest entry to say only why the two need no relation',
  ]);
  assert.deepEqual(markers(d.description, 'ABC-2').after, ['ABC-1']);
  assert.deepEqual(textEdges(new Map([['ABC-2', d.description]])), []);
});

// ---- the CLI, against a sandbox repo, a temp home and a fake Linear ----

const PEOPLE_TEXT = '## Qué hay que construir\n\n* Repo: app.\n* Leer deal.id del negocio.';
const OLD_BLOCK = '+++ Notas del agente\n\n**Casos de aceptación**\n\n* **c1.** Caso viejo.\n\n**Orden con otras tarjetas**\n\n* **ABC-1.** Sale después de ABC-1: no necesita su código.\n\n+++';

function spikeRecord() {
  return {
    schemaVersion: 1, card: CARD, title: 'Build the thing', project: { slug: SLUG, name: 'Sample' }, origin: 'thin-spike',
    spikedAt: '2026-11-26T20:00:00.000Z', scope: { complete: true, note: null },
    size: { prodLines: 1, testLines: 0, files: 1, repos: ['app'], sharedWith: [], deletionWeight: 0.25 },
    effort: null, fixups: { received: [], caused: [] },
    cases: [{ id: 'c1', given: 'old', when: 'old', then: 'old', source: 'linear', ref: 'linear:ABC-2' }],
    decisions: [], findings: [{ kind: 'risk', text: 'The spike guessed a secret in serverless.yml.', ref: 'linear:ABC-2' }],
    priorFindings: [], openDecisions: [], riskAreas: [], novelty: { newPaths: [] },
    refs: { engram: [], patches: ['app/00002-new.patch'], linear: 'https://linear.app/x/issue/ABC-2', runId: '20261126T200000Z' },
  };
}

function setup({ description = `${PEOPLE_TEXT}\n\n${OLD_BLOCK}`, input = {}, pack = true, projectSlug = SLUG, failOn = null, markdown = { starBullets: true }, live = spikeRecord(), extraRepos = {}, others = [], harvest = null } = {}) {
  const repo = repoWithCard();
  const home = tempDir('keiron-sequencer-record-home-');
  writeFileSync(join(home, 'config.json'), JSON.stringify({
    schemaVersion: 1,
    repos: { app: { name: 'app', checkout: repo.dir, remote: 'origin', defaultBranch: 'main', risk: [{ kind: 'specs', paths: ['**/*.spec.js'] }] }, ...extraRepos },
  }));
  const dir = join(home, SLUG);
  mkdirSync(join(dir, 'packs'), { recursive: true });
  mkdirSync(join(dir, 'harvest'), { recursive: true });
  writeFileSync(join(dir, `${CARD}.json`), `${JSON.stringify(live, null, 2)}\n`);
  if (pack) {
    writeFileSync(join(dir, 'packs', `${CARD}.json`), JSON.stringify({
      schemaVersion: 1, card: CARD, stamp: { descriptionHash: 'x', recordSpikedAt: 'x', runId: null, bases: {} },
      questions: [{ id: 'q1', text: 'How long?', evidence: [], options: [], owner: 'people', answer: { outcome: 'Rows are kept for 90 days', answeredAt: '2026-12-01T00:00:00Z' } }],
    }));
  }
  if (harvest) writeFileSync(join(dir, 'harvest', 'harvest.json'), JSON.stringify({ schemaVersion: 1, project: { slug: SLUG }, ...harvest }));
  writeFileSync(join(dir, 'harvest', 'notes.es.json'), JSON.stringify({ schemaVersion: 1, cards: {
    [CARD]: { d9: { source: textSource({ text: 'Rows are kept for 90 days.' }), es: 'Las filas se guardan 90 días.' } },
  } }));
  const body = {
    cases: [{ given: 'a thing', when: 'it is built', then: 'it reads deal.id', es: 'Dada una cosa, cuando se construye, entonces lee deal.id.' }],
    decisions: [{ text: 'The thing lives in src/thing.js.', es: 'La cosa vive en src/thing.js.' }],
    findings: [],
    priorFindings: [{ text: 'The spike guessed a secret in serverless.yml.', outcome: 'wrong', ref: 'patch' }],
    openDecisions: [{ text: 'Doppler holds THING_URL in every environment.', impact: 'gate', type: 'env', evidence: 'src/thing.js reads process.env.THING_URL at boot.', es: 'Doppler tiene THING_URL en cada ambiente.' }],
    drafts: { comments: [{ card: CARD, text: 'El alcance cambió: ahora usa Doppler.' }] },
    ...input,
  };
  const inputPath = join(home, 'input.json');
  writeFileSync(inputPath, JSON.stringify(body));
  const linear = fakeLinearStore({
    project: { id: 'project-uuid', slugId: projectSlug, name: 'Sample', url: 'u' },
    issues: [{ identifier: CARD, title: 'Build the thing', url: 'https://linear.app/x/issue/ABC-2', description }, ...others],
    markdown, failOn,
  });
  const cli = (...extra) => run([SLUG, CARD, '--input', inputPath, '--repo', 'app', ...extra], {
    env: { LINEAR_API_KEY: 'lin_api_0123456789abcdef0123456789abcdef' }, fetchImpl: linear.fetchImpl, now: () => NOW, home, sleep: async () => {},
  });
  return { repo, home, dir, linear, cli, inputPath, dispose: () => repo.dispose() };
}

const parse = r => JSON.parse(r.stdout);

async function descriptionOf(s) {
  const r = await s.linear.fetchImpl('x', { body: JSON.stringify({ query: 'query IssueState($id: String!) { issue(id: $id) { id } }', variables: { id: CARD } }), headers: {} });
  return (await r.json()).data.issue.description;
}

test('a dry run builds the record and the block and writes nothing', async () => {
  const s = setup();
  try {
    const r = await s.cli();
    assert.equal(r.code, 0, r.stderr);
    const out = parse(r);
    assert.equal(out.status, 'dry-run');
    assert.equal(out.record.unchanged, false);
    assert.deepEqual(out.record.size, { prodLines: 1, testLines: 2, files: 2, repos: ['app'], sharedWith: [], deletionWeight: 0.25 });
    assert.deepEqual(out.packAnswers.carried, ['pack:ABC-2#q1']);
    assert.deepEqual(out.translations.reused, ['d2']);
    assert.match(out.block.after, /\*\*o1\.\*\* Doppler tiene THING_URL en cada ambiente\. \(antes de mergear o desplegar, la deciden personas\)/);
    assert.match(out.block.after, /- \*\*ABC-1\.\*\* Sale después de ABC-1: no necesita su código\./);
    assert.deepEqual(out.drafts.comments, [{ card: CARD, text: 'El alcance cambió: ahora usa Doppler.' }]);
    assert.equal(s.linear.mutations.length, 0);
    assert.equal(existsSync(join(s.dir, 'runs')), false);
    assert.equal(existsSync(join(s.dir, 'spike')), false);
  } finally {
    s.dispose();
  }
});

test('--write replaces the record, keeps the old one in history and replaces only the notes block', async () => {
  const s = setup();
  try {
    const r = await s.cli('--write');
    assert.equal(r.code, 0, r.stderr);
    const out = parse(r);
    assert.equal(out.status, 'written');
    assert.deepEqual(out.linear, { written: true, verified: true });
    const record = JSON.parse(readFileSync(join(s.dir, `${CARD}.json`), 'utf8'));
    assert.deepEqual(validateRecord(record), []);
    assert.equal(record.origin, 'existing-pr');
    assert.equal(record.effort, null);
    assert.equal(record.spikedAt, NOW.toISOString());
    assert.deepEqual(record.refs.patches, [PATCH]);
    assert.equal(record.refs.runId, '20261202T150000Z');
    assert.deepEqual(record.decisions.map(d => d.ref), [`patch:${PATCH}`, 'pack:ABC-2#q1']);
    assert.deepEqual(record.packAnswers, [{ id: 'q1', now: 'd2' }]);
    assert.deepEqual(record.priorFindings, [{ text: 'The spike guessed a secret in serverless.yml.', outcome: 'wrong', ref: `patch:${PATCH}` }]);
    assert.deepEqual(record.riskAreas, [{ kind: 'specs', paths: ['app/src/thing.spec.js'] }]);
    assert.deepEqual(readdirSync(join(s.dir, 'spike', 'history', CARD)), ['2026-11-26T20-00-00.000Z.json']);
    const patch = readFileSync(join(s.dir, 'runs', '20261202T150000Z', 'patches', PATCH), 'utf8');
    assert.match(patch, /src\/thing\.js/);
    assert.doesNotMatch(patch, /src\/base\.js/);

    const description = await descriptionOf(s);
    assert.ok(normalizeDescription(description).startsWith(`${normalizeDescription(PEOPLE_TEXT)}\n\n+++ Notas del agente`), description);
    assert.doesNotMatch(description, /Caso viejo/);
    assert.match(description, /\* \*\*ABC-1\.\*\* Sale después de ABC-1/);
    assert.deepEqual(s.linear.mutations.map(m => m.name), ['DescriptionUpdate']);

    const notes = JSON.parse(readFileSync(join(s.dir, 'harvest', 'notes.es.json'), 'utf8')).cards[CARD];
    assert.equal(notes.o1.es, 'Doppler tiene THING_URL en cada ambiente.');
    assert.equal(notes.d2.es, 'Las filas se guardan 90 días.');
    const [backup] = readdirSync(join(s.dir, 'record', CARD));
    const saved = JSON.parse(readFileSync(join(s.dir, 'record', CARD, backup), 'utf8'));
    assert.match(saved.before.block, /Caso viejo/);
    assert.deepEqual(Object.keys(saved.before.notesEs), ['d9']);
    const log = readFileSync(join(s.dir, 'harvest', 'applied.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.equal(log.length, 1);
    assert.equal(log[0].type, 'notes.replace');
    assert.equal(log[0].result, 'applied');
    assert.match(log[0].before.block, /Caso viejo/);
  } finally {
    s.dispose();
  }
});

test('running again with the same input writes nothing: no new record, no history, no Linear write', async () => {
  const s = setup();
  try {
    assert.equal((await s.cli('--write')).code, 0);
    const before = readFileSync(join(s.dir, `${CARD}.json`), 'utf8');
    const again = await run([SLUG, CARD, '--input', s.inputPath, '--repo', 'app', '--write'], {
      env: { LINEAR_API_KEY: 'lin_api_0123456789abcdef0123456789abcdef' }, fetchImpl: s.linear.fetchImpl, now: () => new Date('2026-12-02T16:00:00.000Z'), home: s.home, sleep: async () => {},
    });
    assert.equal(again.code, 0, again.stderr);
    const out = parse(again);
    assert.equal(out.status, 'unchanged');
    assert.equal(out.record.unchanged, true);
    assert.equal(out.block.changed, false);
    assert.equal(out.linear.written, false);
    assert.equal(readFileSync(join(s.dir, `${CARD}.json`), 'utf8'), before);
    assert.deepEqual(readdirSync(join(s.dir, 'runs')), ['20261202T150000Z']);
    assert.deepEqual(readdirSync(join(s.dir, 'spike', 'history', CARD)).length, 1);
    assert.deepEqual(s.linear.mutations.map(m => m.name), ['DescriptionUpdate']);
  } finally {
    s.dispose();
  }
});

test('a missing translation stops before anything is written, exit 4', async () => {
  const s = setup({ input: { decisions: [{ text: 'Untranslated decision.' }] } });
  try {
    const r = await s.cli('--write');
    assert.equal(r.code, 4);
    const out = parse(r);
    assert.equal(out.status, 'incomplete');
    assert.deepEqual(out.translations.missing.map(m => m.id), ['d1']);
    assert.equal(existsSync(join(s.dir, 'runs')), false);
    assert.equal(s.linear.mutations.length, 0);
  } finally {
    s.dispose();
  }
});

test('a previous finding with no outcome, or a card of another project, is refused before any write', async () => {
  const dropped = setup({ input: { priorFindings: [] } });
  try {
    const r = await dropped.cli('--write');
    assert.equal(r.code, 4);
    assert.match(r.stderr, /no longer stated/);
    assert.equal(existsSync(join(dropped.dir, 'runs')), false);
  } finally {
    dropped.dispose();
  }
  const other = setup({ projectSlug: 'fff000fff000' });
  try {
    const r = await other.cli('--write');
    assert.equal(r.code, 5);
    assert.match(r.stderr, /not in abc123abc123/);
  } finally {
    other.dispose();
  }
});

test('a description with two agent notes blocks is refused before any write, exit 5', async () => {
  const s = setup({ description: `${PEOPLE_TEXT}\n\n${OLD_BLOCK}\n\n${OLD_BLOCK}` });
  try {
    const r = await s.cli('--write');
    assert.equal(r.code, 5);
    assert.match(r.stderr, /2 agent notes blocks/);
    assert.equal(existsSync(join(s.dir, 'runs')), false);
    assert.equal(s.linear.mutations.length, 0);
  } finally {
    s.dispose();
  }
});

test('a card with no block gets one appended after the text people wrote', async () => {
  const s = setup({ description: PEOPLE_TEXT });
  try {
    const r = await s.cli('--write');
    assert.equal(r.code, 0, r.stderr);
    const description = await descriptionOf(s);
    assert.ok(normalizeDescription(description).startsWith(`${normalizeDescription(PEOPLE_TEXT)}\n\n+++ Notas del agente`), description);
    assert.doesNotMatch(description, /Orden con otras tarjetas/);
  } finally {
    s.dispose();
  }
});

const KEYED = { LINEAR_API_KEY: KEY };
const again = (s, at = '2026-12-02T16:00:00.000Z', fetchImpl = s.linear.fetchImpl) => run([SLUG, CARD, '--input', s.inputPath, '--repo', 'app', '--write'], {
  env: KEYED, fetchImpl, now: () => new Date(at), home: s.home, sleep: async () => {},
});

test('an input with no decisions list is refused with exit 4, not an internal error', async () => {
  const s = setup({ input: { decisions: undefined } });
  try {
    const r = await s.cli('--write');
    assert.equal(r.code, 4, r.stderr);
    assert.match(r.stderr, /decisions/);
  } finally {
    s.dispose();
  }
});

test('a gate with no evidence is refused with exit 4; an open question needs none', async () => {
  const unverified = setup({ input: { openDecisions: [{ text: 'The frontend could break on the hidden object.', impact: 'gate', es: 'El front podría romperse.' }] } });
  try {
    const r = await unverified.cli('--write');
    assert.equal(r.code, 4, r.stderr);
    assert.match(r.stderr, /openDecisions\[0\]\.evidence/);
    assert.equal(unverified.linear.mutations.length, 0);
  } finally {
    unverified.dispose();
  }
  const question = setup({ input: { openDecisions: [{ text: 'Which retention period applies is open.', impact: 'detail', es: 'Qué retención aplica está abierto.' }] } });
  try {
    const r = await question.cli();
    assert.equal(r.code, 0, r.stderr);
  } finally {
    question.dispose();
  }
});

test('a gate with no type is refused with exit 4 and names the item', async () => {
  const untyped = setup({ input: { openDecisions: [{ text: 'Doppler holds THING_URL in every environment.', impact: 'gate',
    evidence: 'src/thing.js reads process.env.THING_URL at boot.', es: 'Doppler tiene THING_URL en cada ambiente.' }] } });
  try {
    const r = await untyped.cli('--write');
    assert.equal(r.code, 4, r.stderr);
    assert.match(r.stderr, /openDecisions\[0\]\.type: a gate needs its type, env, infra or other/);
    assert.equal(untyped.linear.mutations.length, 0);
  } finally {
    untyped.dispose();
  }
});

test('a gate keeps its type in the record', async () => {
  const s = setup();
  try {
    const r = await s.cli('--write');
    assert.equal(r.code, 0, r.stderr);
    const record = JSON.parse(readFileSync(join(s.dir, `${CARD}.json`), 'utf8'));
    assert.equal(record.openDecisions[0].type, 'env');
  } finally {
    s.dispose();
  }
});

test('an infra gate is recorded with its type', async () => {
  const s = setup({ input: { openDecisions: [{ text: 'infra-cdk creates the request-logs bucket in every environment.', impact: 'gate', type: 'infra',
    evidence: 'src/logs.js writes to the bucket named by AWS_S3_REQUEST_LOGS_BUCKET.', es: 'infra-cdk crea el bucket de request-logs en cada ambiente.' }] } });
  try {
    const r = await s.cli('--write');
    assert.equal(r.code, 0, r.stderr);
    const record = JSON.parse(readFileSync(join(s.dir, `${CARD}.json`), 'utf8'));
    assert.equal(record.openDecisions[0].type, 'infra');
  } finally {
    s.dispose();
  }
});

test('a gate keeps its evidence in the record', async () => {
  const s = setup();
  try {
    const r = await s.cli('--write');
    assert.equal(r.code, 0, r.stderr);
    const record = JSON.parse(readFileSync(join(s.dir, `${CARD}.json`), 'utf8'));
    assert.equal(record.openDecisions[0].evidence, 'src/thing.js reads process.env.THING_URL at boot.');
  } finally {
    s.dispose();
  }
});

test('a Linear write that fails leaves the record written, and the next run writes only Linear', async () => {
  const s = setup({ failOn: { op: 'DescriptionUpdate', as: 'http500' } });
  try {
    const first = await s.cli('--write');
    assert.equal(first.code, 1);
    assert.ok(existsSync(join(s.dir, 'runs', '20261202T150000Z')));
    const r = await again(s);
    assert.equal(r.code, 0, r.stderr);
    const out = parse(r);
    assert.equal(out.record.unchanged, true);
    assert.deepEqual(out.linear, { written: true, verified: true });
    assert.deepEqual(readdirSync(join(s.dir, 'runs')), ['20261202T150000Z']);
    assert.equal(readdirSync(join(s.dir, 'spike', 'history', CARD)).length, 1);
  } finally {
    s.dispose();
  }
});

test('a write whose read-back changes the text people wrote is unverified, exit 6, with the backup kept', async () => {
  const s = setup({ description: `${PEOPLE_TEXT}\n\n<!-- keiron-sequencer:thing -->\n\n${OLD_BLOCK}`, markdown: { dropComments: true, starBullets: true } });
  try {
    const r = await s.cli('--write');
    assert.equal(r.code, 6, r.stderr);
    const out = parse(r);
    assert.equal(out.status, 'unverified');
    assert.equal(out.linear.restUnchanged, false);
    assert.equal(readdirSync(join(s.dir, 'record', CARD)).length, 1);
    assert.match(readFileSync(join(s.dir, 'harvest', 'applied.jsonl'), 'utf8'), /"result":"unverified"/);
  } finally {
    s.dispose();
  }
});

test('a card whose description changes while recording is not written to Linear, exit 5', async () => {
  const s = setup();
  try {
    let reads = 0;
    const racing = async (url, init) => {
      const body = JSON.parse(init.body);
      if (/query IssueState/.test(body.query) && reads++ === 0) {
        await s.linear.fetchImpl(url, { ...init, body: JSON.stringify({ query: 'mutation DescriptionUpdate($id: String!, $description: String!) { issueUpdate(id: $id, input: { description: $description }) { success issue { id } } }', variables: { id: CARD, description: 'someone edited it' } }) });
      }
      return s.linear.fetchImpl(url, init);
    };
    const r = await again(s, NOW.toISOString(), racing);
    assert.equal(r.code, 5, r.stderr);
    assert.match(r.stderr, /changed while recording/);
    assert.equal(s.linear.mutations.length, 1);
  } finally {
    s.dispose();
  }
});

test('a card built in two repos keeps the other repo\'s patch, size and risk paths from the record the step wrote', async () => {
  const other = spikeRecord();
  const built = {
    ...other, origin: 'existing-pr', findings: [], priorFindings: [],
    size: { prodLines: 4, testLines: 0, files: 1, repos: ['web'], sharedWith: [], deletionWeight: 0.25 },
    riskAreas: [{ kind: 'ui', paths: ['web/src/page.tsx'] }], novelty: { newPaths: ['web/pages/'] },
    refs: { ...other.refs, patches: ['web/00002-existing.patch'], runId: '20261201T100000Z' },
  };
  const s = setup({ live: built, input: { priorFindings: [] }, extraRepos: { web: { name: 'web', checkout: '/nonexistent/web', remote: 'origin', defaultBranch: 'main' } } });
  try {
    const webPatch = 'diff --git a/src/page.tsx b/src/page.tsx\n--- a/src/page.tsx\n+++ b/src/page.tsx\n@@ -1 +1,4 @@\n+a\n+b\n+c\n+d\n';
    mkdirSync(join(s.dir, 'runs', '20261201T100000Z', 'patches', 'web'), { recursive: true });
    writeFileSync(join(s.dir, 'runs', '20261201T100000Z', 'patches', 'web', '00002-existing.patch'), webPatch);
    const r = await s.cli('--write');
    assert.equal(r.code, 0, r.stderr);
    const record = JSON.parse(readFileSync(join(s.dir, `${CARD}.json`), 'utf8'));
    assert.deepEqual(record.refs.patches, [PATCH, 'web/00002-existing.patch']);
    assert.deepEqual(record.size.repos, ['app', 'web']);
    assert.equal(record.size.prodLines, 5);
    assert.deepEqual(record.riskAreas, [{ kind: 'specs', paths: ['app/src/thing.spec.js'] }, { kind: 'ui', paths: ['web/src/page.tsx'] }]);
    assert.deepEqual(record.novelty.newPaths, ['web/pages/']);
    assert.equal(readFileSync(join(s.dir, 'runs', '20261202T150000Z', 'patches', 'web', '00002-existing.patch'), 'utf8'), webPatch);
  } finally {
    s.dispose();
  }
});

test('with no input the step only reads, and takes the project from the card when no slug is given', async () => {
  const s = setup();
  try {
    const r = await run([CARD, '--repo', 'app'], { env: { LINEAR_API_KEY: KEY }, fetchImpl: s.linear.fetchImpl, now: () => NOW, home: s.home });
    assert.equal(r.code, 0, r.stderr);
    const out = parse(r);
    assert.equal(out.status, 'needs-input');
    assert.equal(out.slug, SLUG);
    assert.equal(out.commits.list.length, 2);
    assert.deepEqual(out.live.findings.map(f => f.text), ['The spike guessed a secret in serverless.yml.']);
    assert.deepEqual(out.packAnswers, [{ ref: 'pack:ABC-2#q1', question: 'How long?', outcome: 'Rows are kept for 90 days' }]);
    assert.match(out.block, /Caso viejo/);
    assert.equal(existsSync(join(s.dir, 'runs')), false);
  } finally {
    s.dispose();
  }
});

test('a card whose project was never spiked is skipped with exit 0 and nothing written', async () => {
  const s = setup({ projectSlug: 'fff000fff000' });
  try {
    const r = await run([CARD, '--repo', 'app', '--input', s.inputPath, '--write'], { env: { LINEAR_API_KEY: KEY }, fetchImpl: s.linear.fetchImpl, now: () => NOW, home: s.home });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(parse(r).status, 'skipped');
    assert.match(parse(r).reason, /never spiked/);
    assert.equal(s.linear.mutations.length, 0);
  } finally {
    s.dispose();
  }
});

test('usage errors exit 2 and a missing Linear key exits 3', async () => {
  assert.equal((await run([SLUG, CARD], { env: { LINEAR_API_KEY: KEY } })).code, 2);
  assert.equal((await run([CARD, '--repo', 'app', '--write'], { env: { LINEAR_API_KEY: KEY } })).code, 2);
  assert.equal((await run(['nope', CARD, '--input', 'x', '--repo', 'app'], { env: { LINEAR_API_KEY: 'lin_api_0123456789abcdef0123456789abcdef' } })).code, 2);
  assert.equal((await run([SLUG, CARD, '--input', 'x', '--repo', 'app'], { env: {}, keyFile: '/nonexistent/key' })).code, 3);
});

test('gates that close a loop are refused with exit 4 before any write, naming each wait', async () => {
  const other = (identifier, after) => ({ identifier, title: `Card ${identifier}`, url: `https://linear.app/x/issue/${identifier}`, description: gates({ after }) });
  const cases = [
    [{ others: [other('ABC-1', [CARD])] }, 'ABC-1, ABC-2: ABC-1 ships after ABC-2 (its order line), ABC-2 ships after ABC-1 (its order line)'],
    [{ others: [other('ABC-1', []), other('ABC-3', [CARD])], input: { openDecisions: [{ text: 'Deploy ABC-3 first.', impact: 'gate', type: 'other', ref: 'linear:ABC-3', evidence: 'src/thing.js calls ABC-3.', es: 'Desplegar ABC-3 antes.' }] } },
      'ABC-2, ABC-3: ABC-2 ships after ABC-3 (openDecisions[0]), ABC-3 ships after ABC-2 (its order line)'],
  ];
  for (const [over, loop] of cases) {
    const s = setup({ description: `${PEOPLE_TEXT}\n\n${gates({ after: ['ABC-1'] })}`, ...over });
    try {
      const r = await s.cli('--write');
      assert.equal(r.code, 4, r.stderr);
      assert.ok(r.stderr.includes(`the gates close a loop among ${loop}`), r.stderr);
      assert.equal(existsSync(join(s.dir, 'runs')), false);
      assert.equal(s.linear.mutations.length, 0);
    } finally {
      s.dispose();
    }
  }
});

test('a gate on a card the card ships after is refused with exit 4 before any write', async () => {
  const gate = { text: 'Deploy ABC-1 before this card.', impact: 'gate', type: 'other', ref: 'linear:ABC-1', evidence: 'src/thing.js calls the route ABC-1 adds.', es: 'Desplegar ABC-1 antes de esta tarjeta.' };
  for (const description of [`${PEOPLE_TEXT}\n\n${OLD_BLOCK}`, `${PEOPLE_TEXT}\n\n${gates({ after: ['ABC-1'] })}`]) {
    const s = setup({ description, input: { openDecisions: [gate] } });
    try {
      const r = await s.cli('--write');
      assert.equal(r.code, 4, r.stderr);
      assert.match(r.stderr, /openDecisions\[0\] \("Deploy ABC-1 before this card\."\) is a gate on ABC-1, which the card already ships after: drop it/);
      assert.equal(existsSync(join(s.dir, 'runs')), false);
      assert.equal(s.linear.mutations.length, 0);
    } finally {
      s.dispose();
    }
  }
});

const harvestOf = s => JSON.parse(readFileSync(join(s.dir, 'harvest', 'harvest.json'), 'utf8'));

test('an order harvest decided for a started card is written in its block, and a gate on that card is refused', async () => {
  const harvest = { edges: [
    { from: 'ABC-1', to: CARD, kind: 'contract', evidence: 'src/thing.js calls the route ABC-1 adds.' },
    { from: 'ABC-3', to: CARD, kind: 'code', evidence: 'Same file.' },
    { from: 'ABC-4', to: CARD, kind: 'deploy', evidence: 'Held.', hold: 'not yet' },
  ] };
  const plain = setup({ description: PEOPLE_TEXT, harvest });
  try {
    const r = await plain.cli();
    assert.equal(r.code, 0, r.stderr);
    const out = parse(r);
    assert.match(out.block.after, /\*\*ABC-1\.\*\* Usa el contrato de ABC-1/);
    assert.doesNotMatch(out.block.after, /ABC-3|ABC-4/);
  } finally {
    plain.dispose();
  }
  const gate = { text: 'ABC-1 must be in production before this card deploys.', impact: 'gate', type: 'other', ref: 'linear:ABC-1',
    evidence: 'src/thing.js calls the route ABC-1 adds.', es: 'ABC-1 debe estar en producción antes de desplegar esta tarjeta.' };
  const gated = setup({ description: PEOPLE_TEXT, harvest, input: { openDecisions: [gate] } });
  try {
    const r = await gated.cli('--write');
    assert.equal(r.code, 4, r.stderr);
    assert.match(r.stderr, /is a gate on ABC-1, which the card already ships after: drop it/);
    assert.equal(gated.linear.mutations.length, 0);
  } finally {
    gated.dispose();
  }
});

test('an order found while building is written in the block and added to harvest.json, and a gate on it is refused', async () => {
  const order = { after: 'ABC-5', kind: 'deploy', evidence: 'src/thing.js reads the column ABC-5 adds.' };
  const s = setup({ description: PEOPLE_TEXT, harvest: { edges: [] }, input: { orders: [order] } });
  try {
    const r = await s.cli('--write');
    assert.equal(r.code, 0, r.stderr);
    assert.match(await descriptionOf(s), /\*\*ABC-5\.\*\* Sale después de ABC-5: no necesita su código\./);
    assert.deepEqual(harvestOf(s).edges, [{ from: 'ABC-5', to: CARD, kind: 'deploy', evidence: order.evidence, ref: `record ${CARD}` }]);
  } finally {
    s.dispose();
  }
  const gate = { text: 'Deploy ABC-5 first.', impact: 'gate', type: 'other', ref: 'linear:ABC-5', evidence: order.evidence, es: 'Desplegar ABC-5 primero.' };
  const gated = setup({ description: PEOPLE_TEXT, harvest: { edges: [] }, input: { orders: [order], openDecisions: [gate] } });
  try {
    const r = await gated.cli('--write');
    assert.equal(r.code, 4, r.stderr);
    assert.match(r.stderr, /is a gate on ABC-5, which the card already ships after: drop it/);
    assert.deepEqual(harvestOf(gated).edges, []);
  } finally {
    gated.dispose();
  }
});

test('an order the record step cannot write is refused with exit 4 before any write', async () => {
  const table = [
    [{ after: CARD, kind: 'deploy', evidence: 'x' }, /orders\[0\]\.after/],
    [{ after: 'ABC-5', kind: 'code', evidence: 'x' }, /orders\[0\]\.kind/],
    [{ after: 'ABC-5', kind: 'deploy' }, /orders\[0\]\.evidence/],
    [{ after: 'ABC-3', kind: 'deploy', evidence: 'x' }, /orders\[0\]: harvest\.json has ABC-3 -> ABC-2 as a code edge/],
  ];
  for (const [order, expected] of table) {
    const s = setup({ description: PEOPLE_TEXT, harvest: { edges: [{ from: 'ABC-3', to: CARD, kind: 'code', evidence: 'Same file.' }] }, input: { orders: [order] } });
    try {
      const r = await s.cli('--write');
      assert.equal(r.code, 4, JSON.stringify(order) + r.stderr);
      assert.match(r.stderr, expected);
      assert.equal(s.linear.mutations.length, 0);
    } finally {
      s.dispose();
    }
  }
});

test('a gate on the card itself or an unrelated card, or a design question on a card it ships after, is kept', async () => {
  const s = setup({ input: { openDecisions: [
    { text: 'Doppler holds THING_URL in every environment.', impact: 'gate', type: 'env', evidence: 'src/thing.js reads process.env.THING_URL at boot.', es: 'Doppler tiene THING_URL en cada ambiente.' },
    { text: 'Ops grants the field right first.', impact: 'gate', type: 'other', ref: 'linear:ABC-7', evidence: 'src/thing.js checks the field right.', es: 'Ops otorga primero el permiso del campo.' },
    { text: 'Should the chip reuse what ABC-1 adds?', impact: 'design', ref: 'linear:ABC-1', es: '¿El chip reutiliza lo que agrega ABC-1?' },
  ] } });
  try {
    const r = await s.cli('--write');
    assert.equal(r.code, 0, r.stderr);
    const record = JSON.parse(readFileSync(join(s.dir, `${CARD}.json`), 'utf8'));
    assert.deepEqual(record.openDecisions.map(d => d.ref), ['linear:ABC-2', 'linear:ABC-7', 'linear:ABC-1']);
  } finally {
    s.dispose();
  }
});

test('the read-only step names the cards the card ships after', async () => {
  const s = setup();
  try {
    const r = await run([SLUG, CARD, '--repo', 'app'], { env: KEYED, fetchImpl: s.linear.fetchImpl, now: () => NOW, home: s.home });
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(parse(r).shipsAfter, ['ABC-1']);
  } finally {
    s.dispose();
  }
});
