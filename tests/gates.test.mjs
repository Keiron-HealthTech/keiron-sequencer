import { test } from 'node:test';
import assert from 'node:assert/strict';
import { caseSource, computePlan, renderNotesBlock, textSource } from '../scripts/lib/harvest.mjs';
import { classify } from '../scripts/lib/next/free.mjs';
import { markers } from '../scripts/lib/next/text.mjs';
import { draftPack } from '../scripts/lib/packs.mjs';
import { OPEN_DECISION_IMPACTS, validateRecord } from '../scripts/lib/record.mjs';
import { verdict } from '../scripts/lib/records.mjs';
import { buildBrief } from '../scripts/lib/start/brief.mjs';
import { routeFor } from '../scripts/lib/start/route.mjs';
import { guardNetwork } from './helpers/no-network.mjs';
import { appRepo, CARD, FAKE_CHECKOUT, fakeStartFixture, GIT_BRANCH_NAME, startIssue, startRecord } from './helpers/start-fixture.mjs';

guardNetwork();

// The shape of a small backend card (made-up keys and text): CRM-94 is three production lines in the app repo. Its one open
// decision is who owns a caller of the route before the check is enforced: a rollout precondition, not a design question.
// CRM-29, in the web repo with an open PR, blocks it in Linear only because it has to ship first.
const GATE_TEXT = 'Who owns the script that calls GET /items/:id, and does it get read access or move off the route, before the check is enforced?';
const gateDecision = { text: GATE_TEXT, impact: 'gate', status: 'open', owner: 'people' };
const designDecision = { text: 'Whether the check lives in a guard or in the service.', impact: 'design', status: 'open', owner: 'people' };

const record = (open = [gateDecision]) => startRecord(CARD, {
  size: { prodLines: 3, testLines: 9, files: 2, repos: ['app-repo'], sharedWith: [], deletionWeight: 0.25 },
  openDecisions: open,
  novelty: { newPaths: [] },
});

// ---------- item 20: a gate open decision ----------

test('an open decision can be tagged gate, next to design and detail', () => {
  assert.deepEqual(OPEN_DECISION_IMPACTS, ['design', 'detail', 'gate']);
  assert.deepEqual(validateRecord(record()), []);
});

test('a gate never makes the verdict SDD; a design decision still does', () => {
  assert.equal(verdict(record([gateDecision]), 'S'), 'No SDD');
  assert.equal(verdict(record([gateDecision, designDecision]), 'S'), 'SDD');
});

test('a gate is no people decision for the route', () => {
  const verdictOf = { value: 'No SDD', tier: 'S', label: 'S · 12 lines' };
  const route = routeFor({ verdict: verdictOf, record: record([gateDecision]), siblings: { dependents: [] } }, GIT_BRANCH_NAME);
  assert.equal(route.route, 'tdd');
  assert.ok(route.reasons.includes('people-decisions:0'), route.reasons.join(' '));
});

test('a gate is never a question of the decision pack', () => {
  const pack = draftPack(record([gateDecision, designDecision]), { description: 'x' });
  assert.deepEqual(pack.questions.map(q => q.text), [designDecision.text]);
});

test('the start brief lists each gate as a condition to clear before merging or deploying', () => {
  const brief = buildBrief({ record: record([gateDecision, designDecision]) });
  assert.deepEqual(brief.gates, [{ kind: 'decision', text: GATE_TEXT }]);
  assert.deepEqual(buildBrief({ record: null, recordNote: 'no record' }).gates, []);
});

test('the harvest notes mark a gate in the open decisions section', () => {
  const r = { card: CARD, cases: record().cases, decisions: [], openDecisions: [gateDecision, { ...gateDecision, owner: 'code', status: 'narrowed' }] };
  const notes = {
    c1: { source: caseSource(r.cases[0]), es: 'Caso.' },
    o1: { source: textSource(gateDecision), es: 'Quién es dueño del script.' },
    o2: { source: textSource(gateDecision), es: 'Quién es dueño del script.' },
  };
  const block = renderNotesBlock(r, notes);
  assert.ok(block.includes('- **o1.** Quién es dueño del script. (antes de mergear o desplegar, la deciden personas)'), block);
  assert.ok(block.includes('- **o2.** Quién es dueño del script. (acotada, antes de mergear o desplegar)'), block);
});

// ---------- item 21: the edge kind decides whether a card can be built ----------

test('"Sale después de" names the cards a card only ships after, in every form Linear writes a mention', () => {
  assert.deepEqual(markers('Sale después de CRM-29.').after, ['CRM-29']);
  assert.deepEqual(markers('sale después de CRM-29 y CRM-31').after, ['CRM-29', 'CRM-31']);
  assert.deepEqual(markers('Sale después de [CRM-29](https://linear.app/x/issue/CRM-29/web)').after, ['CRM-29']);
  assert.deepEqual(markers('- **CRM-29.** Sale después de CRM-29: no necesita su código.').after, ['CRM-29']);
  assert.deepEqual(markers('No sale después de CRM-29.').after, []);
  assert.deepEqual(markers('Depende de CRM-29.').after, []);
});

const SHA = 'a'.repeat(40);
const repo = (name, github, checkout) => ({ name, github, checkout, url: null, remote: 'origin', defaultBranch: 'main', setup: [], risk: [] });
const CONFIG = { schemaVersion: 1, repos: { app: repo('app-repo', 'acme/app', '/src/app'), web: repo('web-repo', 'acme/web', '/src/web') } };
const card = (key, over = {}) => ({
  key, title: `app-repo: Card ${key}`, url: `https://linear.app/x/issue/${key}`, status: 'Todo', statusType: 'unstarted',
  milestone: 'M1', milestoneOrder: 1, milestoneTargetDate: null, dueDate: null, estimate: null, assignee: null, labels: [],
  attachments: [], size: null, downstream: 0, offMapBlockers: [], rank: Number(key.split('-')[1]), due: null, deadline: 'overdue',
  deadlineFrom: 'card', ...over,
});
const pr = (n, over = {}) => ({
  repoDir: 'app', github: 'acme/app', number: n, state: 'OPEN', isDraft: false, mergedAt: null, baseRefName: 'main',
  headRefName: `crm-${n}-x`, title: `[CRM-${n}] x`, url: `https://github.com/acme/app/pull/${n}`, via: 'open', ...over,
});
const work = () => ({
  repos: new Map(['app', 'web'].map(dir => [dir, {
    path: `/src/${dir}`, contains: () => null, heads: { main: SHA },
    checkout: { branches: { local: ['main'], remote: ['main'] }, tracking: { main: SHA } },
  }])),
  local: [],
  failed: new Map(),
});
const BLOCKED = card('CRM-94');
const BLOCKER = card('CRM-29', { title: 'web-repo: Card CRM-29', status: 'In Review', statusType: 'started', rank: 29, deadline: null, deadlineFrom: null });
const WEB_PR = pr(29, { repoDir: 'web', github: 'acme/web', url: 'https://github.com/acme/web/pull/29' });
const classifyWith = ({ description, blocked = BLOCKED, blocker = BLOCKER, blockerPr = WEB_PR, decisionGates, records } = {}) => classify({
  cards: [blocker, blocked], edges: [{ from: 'CRM-29', to: 'CRM-94' }], offMap: new Map(),
  descriptions: new Map([['CRM-94', description ?? 'Haz el chequeo.'], ['CRM-29', 'Esta tarjeta va antes.']]), viewer: { id: 'me', name: 'Me' },
  prs: { byKey: new Map(blockerPr ? [['CRM-29', [blockerPr]]] : []), failed: new Map(), failedFor: new Map() }, work: work(), config: CONFIG,
  ...(decisionGates ? { decisionGates } : {}), ...(records ? { records } : {}),
});
const WEB_GATE = { kind: 'card', card: 'CRM-29', text: 'do not merge or deploy before CRM-29 is merged' };

test('a blocker whose work is in another repo is a gate, as if the card shipped after it: free from the default branch', () => {
  const out = classifyWith();
  assert.deepEqual(out.free.map(f => f.key), ['CRM-94']);
  assert.deepEqual(out.free[0].base, { kind: 'default', ref: 'origin/main', pr: null, costs: [] });
  assert.deepEqual(out.free[0].gates, [WEB_GATE]);
  assert.deepEqual(out.held.map(h => h.key), ['CRM-29']);
});

test('the repos come from the record and the PRs too: a card with no repo in its title is placed by its spike record', () => {
  const blocked = card('CRM-94', { title: 'Card CRM-94' });
  const blocker = { ...BLOCKER, title: 'Card CRM-29' };
  // With no repo for the card, it is as today: the blocker's open PR is the base, never a gate.
  const unknown = classifyWith({ blocked, blocker });
  assert.deepEqual(unknown.free.map(f => [f.key, f.repo, f.base?.kind ?? null, f.gates]), [['CRM-94', 'web-repo', 'stack', []]]);
  const records = new Map([['CRM-94', { card: 'CRM-94', size: { repos: ['app-repo'] }, refs: { patches: [] } }]]);
  const out = classifyWith({ blocked, blocker, records });
  // The record names the card's repo too, so the base is decided here and no repo-unknown warning is given.
  assert.deepEqual(out.free.map(f => [f.key, f.repo, f.base, f.gates]), [['CRM-94', 'app-repo', { kind: 'default', ref: 'origin/main', pr: null, costs: [] }, [WEB_GATE]]]);
  assert.deepEqual(out.warnings.filter(w => w.kind === 'repo-unknown'), []);
});

test('a blocker in the same repo is still a code dependency: stacked on while open, waited for while unstarted', () => {
  const blocker = { ...BLOCKER, title: 'app-repo: Card CRM-29' };
  const open = classifyWith({ blocker, blockerPr: pr(29) });
  assert.deepEqual(open.free.map(f => [f.key, f.base.kind, f.base.ref, f.gates]), [['CRM-94', 'stack', 'origin/crm-29-x', []]]);
  const unstarted = { ...blocker, status: 'Todo', statusType: 'unstarted' };
  const waits = classifyWith({ blocker: unstarted, blockerPr: null });
  assert.deepEqual(waits.overdue.map(o => [o.key, o.reason]), [['CRM-94', 'blocked']]);
  // The same unstarted blocker in the web repo is only a gate.
  const gated = classifyWith({ blocker: { ...unstarted, title: 'web-repo: Card CRM-29' }, blockerPr: null });
  assert.deepEqual(gated.free.filter(f => f.key === 'CRM-94').map(f => [f.base.kind, f.gates]), [['default', [WEB_GATE]]]);
});

test('a card that works in both repos, or a blocker whose repo is unknown, keeps the blocker a code dependency', () => {
  const both = new Map([['CRM-94', { card: 'CRM-94', size: { repos: ['app-repo', 'web-repo'] }, refs: { patches: [] } }]]);
  assert.deepEqual(classifyWith({ records: both }).overdue.map(o => [o.key, o.reason]), [['CRM-94', 'blocked']]);
  const unknown = classifyWith({ blocker: { ...BLOCKER, title: 'Card CRM-29' }, blockerPr: { ...WEB_PR, repoDir: null, github: 'other/x' } });
  assert.deepEqual(unknown.overdue.map(o => [o.key, o.reason]), [['CRM-94', 'blocked']]);
});

test('a merged blocker in another repo leaves no gate', () => {
  const out = classifyWith({ blockerPr: { ...WEB_PR, state: 'MERGED', mergedAt: '2026-11-20T00:00:00Z' } });
  assert.deepEqual(out.free.map(f => [f.key, f.gates]), [['CRM-94', []]]);
});

test('a blocker the card only ships after never blocks it: it is free from the default branch, with the gate', () => {
  const out = classifyWith({ description: 'Haz el chequeo.\n\nSale después de CRM-29.' });
  assert.deepEqual(out.free.map(f => f.key), ['CRM-94']);
  const [free] = out.free;
  assert.deepEqual(free.base, { kind: 'default', ref: 'origin/main', pr: null, costs: [] });
  assert.deepEqual(free.gates, [{ kind: 'card', card: 'CRM-29', text: 'do not merge or deploy before CRM-29 is merged' }]);
});

test('a ship-after blocker in the same repo is not stacked on either', () => {
  const out = classifyWith({ description: 'Sale después de CRM-29.', blockerPr: pr(29) });
  assert.equal(out.free[0].base.kind, 'default');
  assert.equal(out.free[0].gates[0].card, 'CRM-29');
});

test('a merged ship-after blocker leaves no gate, and the record\'s gate decisions are listed with the card gates', () => {
  const merged = pr(29, { state: 'MERGED', mergedAt: '2026-11-20T00:00:00Z' });
  const out = classifyWith({ description: 'Sale después de CRM-29.', blockerPr: merged, decisionGates: new Map([['CRM-94', [GATE_TEXT]]]) });
  assert.deepEqual(out.free[0].gates, [{ kind: 'decision', text: GATE_TEXT }]);
});

test('start bases a card on the default branch past a ship-after blocker, and carries the gate in the plan and the brief', async t => {
  const blocker = startIssue('ABC-2', { state: { name: 'In Progress', type: 'started' }, relations: { nodes: [{ type: 'blocks', relatedIssue: { identifier: CARD } }] } });
  const f = fakeStartFixture({
    issues: [startIssue(CARD, { gitBranchName: GIT_BRANCH_NAME, description: 'Do ABC-1.\n\nSale después de ABC-2.' }), blocker],
    records: [record([gateDecision])],
    gh: argv => (argv.includes('--search') && argv[argv.indexOf('--search') + 1] === 'ABC-2'
      ? JSON.stringify([{ number: 2, state: 'OPEN', isDraft: false, mergedAt: null, baseRefName: 'main', headRefName: 'user/abc-2-x', title: '[ABC-2] x', url: 'https://github.com/acme/app/pull/2' }])
      : '[]'),
  });
  t.after(f.dispose);
  const r = await f.run(['plan', CARD]);
  assert.equal(r.code, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.deepEqual([out.action, out.base.kind, out.base.ref], ['create', 'default', 'origin/main']);
  assert.deepEqual(out.blockers, []);
  assert.deepEqual(out.gates, [
    { kind: 'card', card: 'ABC-2', text: 'do not merge or deploy before ABC-2 is merged', state: { name: 'In Progress', type: 'started' } },
    { kind: 'decision', text: GATE_TEXT },
  ]);
  assert.deepEqual(out.brief.gates, out.gates);
});

test('start bases a card on the default branch past a blocker whose PR is in another repo, and carries it as a gate', async t => {
  const blocker = startIssue('ABC-2', { state: { name: 'In Progress', type: 'started' }, relations: { nodes: [{ type: 'blocks', relatedIssue: { identifier: CARD } }] } });
  const web = appRepo('/fake/web', { name: 'web-repo', github: 'acme/web' });
  const openIn = github => argv => (argv.includes('--search') && argv[argv.indexOf('--search') + 1] === 'ABC-2' && argv[argv.indexOf('--repo') + 1] === github
    ? JSON.stringify([{ number: 2, state: 'OPEN', isDraft: false, mergedAt: null, baseRefName: 'main', headRefName: 'user/abc-2-x', title: '[ABC-2] x', url: `https://github.com/${github}/pull/2` }])
    : '[]');
  const planWith = async (github, flags = []) => {
    const f = fakeStartFixture({
      repos: { app: appRepo(FAKE_CHECKOUT), web }, issues: [startIssue(CARD, { gitBranchName: GIT_BRANCH_NAME }), blocker],
      records: [record([])], gh: openIn(github),
    });
    t.after(f.dispose);
    const r = await f.run(['plan', CARD, ...flags]);
    assert.equal(r.code, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const across = await planWith('acme/web');
  assert.deepEqual([across.action, across.base.kind, across.base.ref], ['create', 'default', 'origin/main']);
  assert.deepEqual(across.blockers, []);
  assert.deepEqual(across.gates, [{ kind: 'card', card: 'ABC-2', text: 'do not merge or deploy before ABC-2 is merged', state: { name: 'In Progress', type: 'started' } }]);
  const same = await planWith('acme/app');
  assert.deepEqual([same.base.kind, same.blockers.map(b => b.key), same.gates], ['stack', ['ABC-2'], []]);
  // A blocker the user names stays one, so it waits for its PR in the other repo again.
  for (const flags of [['--blocker', 'ABC-2'], ['--blocker-pr', 'ABC-2=https://github.com/acme/web/pull/2']]) {
    const named = await planWith('acme/web', flags);
    assert.deepEqual([named.base.kind, named.blockers.map(b => b.key), named.gates], ['wait', ['ABC-2'], []], flags.join(' '));
  }
});

test('start places a blocker by its pushed branches in every repo of the project, as next does', async t => {
  const blocker = startIssue('ABC-2', { state: { name: 'In Progress', type: 'started' }, relations: { nodes: [{ type: 'blocks', relatedIssue: { identifier: CARD } }] } });
  const web = appRepo('/fake/web', { name: 'web-repo', github: 'acme/web' });
  const planWith = async lsRemote => {
    const f = fakeStartFixture({
      repos: { app: appRepo(FAKE_CHECKOUT), web }, issues: [startIssue(CARD, { gitBranchName: GIT_BRANCH_NAME }), blocker],
      records: [record([])], git: { 'ls-remote': lsRemote },
    });
    t.after(f.dispose);
    const r = await f.run(['plan', CARD]);
    assert.equal(r.code, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const pushed = names => names.map(h => `${'a'.repeat(40)}\trefs/heads/${h}\n`).join('');
  // ABC-2 names no repo and has no PR: only its branch, pushed to acme/web, places it.
  const inWeb = await planWith((argv, opts) => pushed(opts.cwd === '/fake/web' ? ['main', 'user/abc-2-x'] : ['main']));
  assert.deepEqual([inWeb.base.kind, inWeb.blockers, inWeb.gates.map(g => g.card)], ['default', [], ['ABC-2']]);
  const inApp = await planWith((argv, opts) => pushed(opts.cwd === '/fake/web' ? ['main'] : ['main', 'user/abc-2-x']));
  assert.deepEqual([inApp.base.kind, inApp.base.ref, inApp.gates], ['stack', 'origin/user/abc-2-x', []]);
  const unread = await planWith((argv, opts) => (opts.cwd === '/fake/web' ? { status: 128, stdout: '', stderr: 'offline' } : pushed(['main'])));
  assert.deepEqual([unread.base.kind, unread.blockers.map(b => b.key), unread.gates], ['ask', ['ABC-2'], []]);
  assert.ok(unread.warnings.some(w => /web-repo: its pushed branches could not be read/.test(w)), JSON.stringify(unread.warnings));
});

// ---------- harvest writes the marker for its deploy and gate edges ----------

const issue = (identifier, over = {}) => ({
  id: `uuid-${identifier}`, identifier, title: `Card ${identifier}`, url: `u/${identifier}`, estimate: null, archivedAt: null,
  state: { name: 'Backlog', type: 'backlog' }, projectMilestone: null, labels: { nodes: [] }, ...over,
});

function world(live = []) {
  const issues = ['CRM-29', 'CRM-94'].map(k => ({ ...issue(k), relations: { nodes: [] }, inverseRelations: { nodes: [] } }));
  const byKey = new Map(issues.map(i => [i.identifier, i]));
  live.forEach(([from, to], n) => {
    byKey.get(from).relations.nodes.push({ id: `r${n}`, type: 'blocks', relatedIssue: { identifier: to, archivedAt: null, state: { type: 'backlog' } } });
    byKey.get(to).inverseRelations.nodes.push({ id: `r${n}`, type: 'blocks', issue: { identifier: from, archivedAt: null, state: { type: 'backlog' } } });
  });
  return {
    raw: { project: { id: 'p', slug: 'c0ffee000001', name: 'P', url: 'u', teams: [{ id: 't', key: 'CRM' }] }, issues, milestones: [], warnings: [] },
    descriptions: new Map(issues.map(i => [i.identifier, { id: i.id, title: i.title, description: 'Texto.', archivedAt: null }])),
  };
}

const harvestPlan = (kind, live) => computePlan({
  harvest: { schemaVersion: 1, project: { slug: 'c0ffee000001' }, edges: [{ from: 'CRM-29', to: 'CRM-94', kind, evidence: 'it ships first' }] },
  records: [], notes: null, ...world(live),
});

test('a deploy or gate edge writes "Sale después de" into the blocked card\'s order notes, and next reads it back', () => {
  for (const kind of ['deploy', 'gate']) {
    for (const live of [[], [['CRM-29', 'CRM-94']]]) {
      const r = harvestPlan(kind, live);
      assert.deepEqual(r.refusals, [], kind);
      const notes = r.plan.ops.filter(op => op.type === 'notes.replace');
      assert.deepEqual(notes.map(op => op.card), ['CRM-94'], kind);
      assert.ok(notes[0].after.block.includes('**Orden con otras tarjetas**\n\n- **CRM-29.** Sale después de CRM-29: no necesita su código.'), notes[0].after.block);
      assert.deepEqual(markers(notes[0].after.description).after, ['CRM-29']);
    }
  }
});

test('a code edge writes no marker', () => {
  const r = harvestPlan('code', []);
  assert.deepEqual(r.plan.ops.filter(op => op.type === 'notes.replace'), []);
});
