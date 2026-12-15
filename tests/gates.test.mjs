import { test } from 'node:test';
import assert from 'node:assert/strict';
import { caseSource, computePlan, renderNotesBlock, textSource } from '../scripts/lib/harvest.mjs';
import { gateWork } from '../scripts/lib/gate-work.mjs';
import { restatedGates } from '../scripts/lib/gates.mjs';
import { classify } from '../scripts/lib/next/free.mjs';
import { markers } from '../scripts/lib/next/text.mjs';
import { draftPack } from '../scripts/lib/packs.mjs';
import { OPEN_DECISION_IMPACTS, validateRecord } from '../scripts/lib/record.mjs';
import { verdict } from '../scripts/lib/records.mjs';
import { buildBrief } from '../scripts/lib/start/brief.mjs';
import { routeFor } from '../scripts/lib/start/route.mjs';
import { gates } from './helpers/gate-text.mjs';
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

test('"Sale después de" is a gate only as the order line on that card, in every form Linear writes a mention', () => {
  const order = line => `**Orden con otras tarjetas**\n\n${line}`;
  assert.deepEqual(markers(order('- **CRM-29.** Sale después de CRM-29: no necesita su código.')).after, ['CRM-29']);
  assert.deepEqual(markers(order('- **CRM-29.** Sale después de [CRM-29](https://linear.app/x/issue/CRM-29/web): no necesita su código.')).after, ['CRM-29']);
  assert.deepEqual(markers(order('- **CRM-29.** Sale después de CRM-29 y CRM-31.')).after, []);
  assert.deepEqual(markers(gates({ after: ['CRM-29', 'CRM-31'] })).after, ['CRM-29', 'CRM-31']);
  assert.deepEqual(markers('Sale después de CRM-29.').after, []);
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
const WEB_WORK = {
  kind: 'pr', repo: 'web', github: 'acme/web', number: 29, url: 'https://github.com/acme/web/pull/29', draft: false, state: 'open',
  branch: 'crm-29-x', read: ['gh pr diff 29 --repo acme/web'],
};
const WEB_GATE = { kind: 'card', card: 'CRM-29', text: 'do not merge or deploy before CRM-29 is merged', work: WEB_WORK };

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
  assert.deepEqual(gated.free.filter(f => f.key === 'CRM-94').map(f => [f.base.kind, f.gates]), [['default', [{ ...WEB_GATE, work: null }]]]);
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
  const out = classifyWith({ description: `Haz el chequeo.\n\n${gates({ after: ['CRM-29'] })}` });
  assert.deepEqual(out.free.map(f => f.key), ['CRM-94']);
  const [free] = out.free;
  assert.deepEqual(free.base, { kind: 'default', ref: 'origin/main', pr: null, costs: [] });
  assert.deepEqual(free.gates, [WEB_GATE]);
});

test('a ship-after blocker in the same repo is not stacked on either', () => {
  const out = classifyWith({ description: gates({ after: ['CRM-29'] }), blockerPr: pr(29) });
  assert.equal(out.free[0].base.kind, 'default');
  assert.equal(out.free[0].gates[0].card, 'CRM-29');
});

test('a merged ship-after blocker leaves no gate, and the record\'s gate decisions are listed with the card gates', () => {
  const merged = pr(29, { state: 'MERGED', mergedAt: '2026-11-20T00:00:00Z' });
  const out = classifyWith({ description: gates({ after: ['CRM-29'] }), blockerPr: merged, decisionGates: new Map([['CRM-94', [GATE_TEXT]]]) });
  assert.deepEqual(out.free[0].gates, [{ kind: 'decision', text: GATE_TEXT }]);
});

const abcWork = (github, repo, over = {}) => ({
  kind: 'pr', repo, github, number: 2, url: `https://github.com/${github}/pull/2`, draft: false, state: 'open', branch: 'user/abc-2-x',
  read: [`gh pr diff 2 --repo ${github}`], ...over,
});

test('start bases a card on the default branch past a ship-after blocker, and carries the gate in the plan and the brief', async t => {
  const blocker = startIssue('ABC-2', { state: { name: 'In Progress', type: 'started' }, relations: { nodes: [{ type: 'blocks', relatedIssue: { identifier: CARD } }] } });
  const f = fakeStartFixture({
    issues: [startIssue(CARD, { gitBranchName: GIT_BRANCH_NAME, description: `Do ABC-1.\n\n${gates({ after: ['ABC-2'] })}` }), blocker],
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
    {
      kind: 'card', card: 'ABC-2', text: 'do not merge or deploy before ABC-2 is merged', state: { name: 'In Progress', type: 'started' },
      work: abcWork('acme/app', 'app'),
    },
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
  assert.deepEqual(across.gates, [{
    kind: 'card', card: 'ABC-2', text: 'do not merge or deploy before ABC-2 is merged', state: { name: 'In Progress', type: 'started' },
    work: abcWork('acme/web', 'web'),
  }]);
  const same = await planWith('acme/app');
  assert.deepEqual([same.base.kind, same.blockers.map(b => b.key), same.gates], ['stack', ['ABC-2'], []]);
  // A blocker the user names stays one, so it waits for its PR in the other repo again.
  for (const flags of [['--blocker', 'ABC-2'], ['--blocker-pr', 'ABC-2=https://github.com/acme/web/pull/2']]) {
    const named = await planWith('acme/web', flags);
    assert.deepEqual([named.base.kind, named.blockers.map(b => b.key), named.gates], ['wait', ['ABC-2'], []], flags.join(' '));
  }
});

test('start holds a contract-gated card until the provider has work, then hands it where that work is', async t => {
  const provider = state => startIssue('ABC-2', { state, title: 'web-repo: Card ABC-2', relations: { nodes: [{ type: 'blocks', relatedIssue: { identifier: CARD } }] } });
  const web = appRepo('/fake/web', { name: 'web-repo', github: 'acme/web' });
  // Each checkout answers with its own remote, so next's scan of local work reads both repos.
  const remote = (argv, opts) => `origin\tgit@github.com:${opts.cwd === '/fake/web' ? 'acme/web' : 'acme/app'}.git (fetch)\n`;
  const planWith = async ({ description = `Do ABC-1.\n\n${gates({ contract: ['ABC-2'] })}`, gh = () => '[]', git = {}, state = { name: 'Todo', type: 'unstarted' } } = {}) => {
    const f = fakeStartFixture({
      repos: { app: appRepo(FAKE_CHECKOUT), web },
      issues: [startIssue(CARD, { gitBranchName: GIT_BRANCH_NAME, description }), provider(state)],
      records: [record([])], gh, git: { remote, ...git },
    });
    t.after(f.dispose);
    const r = await f.run(['plan', CARD]);
    assert.equal(r.code, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const unstarted = await planWith();
  assert.deepEqual([unstarted.action, unstarted.base.kind, unstarted.blockers], ['stop', 'default', []]);
  const held = unstarted.reasons.find(r => r.code === 'contract-undefined');
  assert.equal(held.blocking, true);
  assert.match(held.message, /^ABC-2 has no PR, branch or worktree yet \(Linear: Todo\): its contract is not defined/);
  const [gate] = unstarted.gates;
  assert.deepEqual([gate.card, gate.contract, gate.work], ['ABC-2', true, null]);
  assert.match(gate.use, /its interface does not exist: do not invent it/);
  assert.deepEqual(unstarted.brief.gates, unstarted.gates);
  // A failed read of the provider's repo could hide its branch: the plan says so and does not hold the card.
  const offline = await planWith({ git: { 'ls-remote': (argv, opts) => (opts.cwd === '/fake/web' ? { status: 128, stdout: '', stderr: 'offline' } : `${'a'.repeat(40)}\trefs/heads/main\n`) } });
  assert.equal(offline.action, 'create');
  assert.deepEqual(offline.reasons.filter(r => r.code.startsWith('contract-')).map(r => [r.code, r.blocking]), [['contract-unverified', false]]);

  // A draft PR in the provider's repo is enough: the card starts from its own default branch and reads the draft's diff.
  const draft = await planWith({
    gh: argv => (argv.includes('--search') && argv[argv.indexOf('--search') + 1] === 'ABC-2' && argv[argv.indexOf('--repo') + 1] === 'acme/web'
      ? JSON.stringify([{ number: 2, state: 'OPEN', isDraft: true, mergedAt: null, baseRefName: 'main', headRefName: 'user/abc-2-x', title: '[ABC-2] x', url: 'https://github.com/acme/web/pull/2' }])
      : '[]'),
    state: { name: 'In Progress', type: 'started' },
  });
  assert.deepEqual([draft.action, draft.base.kind], ['create', 'default']);
  assert.deepEqual(draft.gates[0].work, abcWork('acme/web', 'web', { draft: true }));
  assert.match(draft.gates[0].use, /^build against the interface ABC-2 adds in its draft PR acme\/web#2 /);
  assert.equal(draft.reasons.some(r => r.code.startsWith('contract-')), false);

  // A local worktree of the provider is enough too, and the plan says how to read what it holds, committed or not.
  const tree = await planWith({ git: { 'worktree list': `worktree ${FAKE_CHECKOUT}\nHEAD ${'a'.repeat(40)}\nbranch refs/heads/main\n\nworktree /fake/abc-2\nHEAD ${'b'.repeat(40)}\nbranch refs/heads/user/abc-2-x\n\n` } });
  assert.equal(tree.action, 'create');
  assert.deepEqual(tree.gates[0].work, {
    kind: 'local', repo: 'app', branch: 'user/abc-2-x', path: '/fake/abc-2', worktree: true,
    read: ['git -C /fake/abc-2 diff origin/main...user/abc-2-x', 'git -C /fake/abc-2 status --short', 'git -C /fake/abc-2 diff HEAD'],
  });

  // A card that writes the contract out starts before the provider, told to build against its own text.
  const written = await planWith({ description: `Do ABC-1.\n\nContrato: GET /items/:id/attachment devuelve { url }.\n\n${gates({ contract: ['ABC-2'] })}` });
  assert.equal(written.action, 'create');
  assert.deepEqual(written.reasons.filter(r => r.code.startsWith('contract-')).map(r => [r.code, r.blocking]), [['contract-in-card', false]]);
  assert.deepEqual([written.gates[0].contractInCard, written.gates[0].work], [true, null]);
});

test('start never holds a plain ship-after card for its blocker\'s missing work', async t => {
  const blocker = startIssue('ABC-2', { state: { name: 'Todo', type: 'unstarted' } });
  const f = fakeStartFixture({ issues: [startIssue(CARD, { gitBranchName: GIT_BRANCH_NAME, description: `Do ABC-1.\n\n${gates({ after: ['ABC-2'] })}` }), blocker], records: [record([])] });
  t.after(f.dispose);
  const out = JSON.parse((await f.run(['plan', CARD])).stdout);
  assert.equal(out.action, 'create');
  assert.deepEqual(out.gates, [{ kind: 'card', card: 'ABC-2', text: 'do not merge or deploy before ABC-2 is merged', state: { name: 'Todo', type: 'unstarted' }, work: null }]);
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

// ---------- contract gates: the card uses what the other card adds ----------

test('"Usa el contrato de" names a contract gate, which is a ship-after gate too; a "Contrato" line or heading writes it out', () => {
  assert.deepEqual(markers(gates({ contract: ['CRM-29'] })), { ...markers(''), after: ['CRM-29'], contract: ['CRM-29'] });
  assert.deepEqual(markers(gates({ contract: ['CRM-29', 'CRM-31'] })).contract, ['CRM-29', 'CRM-31']);
  assert.deepEqual(markers(gates({ after: ['CRM-28'], contract: ['CRM-29'] })).after, ['CRM-28', 'CRM-29']);
  assert.deepEqual(markers(gates({ after: ['CRM-28'] })).contract, []);
  assert.deepEqual(markers('Usa el contrato de CRM-29.').after, []);
  for (const text of ['Contrato: GET /items/:id devuelve { url }', '**Contrato:** GET /items/:id', '- Contrato: cola items.created', '## Contrato\n\nGET /items/:id']) {
    assert.equal(markers(text).writesContract, true, text);
  }
  // Harvest's own order note names the contract but never writes it out.
  for (const text of ['## Contrato\n', 'Usa el contrato de CRM-29: construye contra la interfaz que agrega.', 'El contrato está en CRM-29.']) {
    assert.equal(markers(text).writesContract, false, text);
  }
});

const CONTRACT = `Haz el chequeo.\n\n${gates({ contract: ['CRM-29'] })}`;
const UNSTARTED_WEB = { ...BLOCKER, status: 'Todo', statusType: 'unstarted' };
const workWith = ({ heads = {}, local = [] } = {}) => {
  const w = work();
  w.repos.get('web').heads = { main: SHA, ...heads };
  w.local = local;
  return w;
};
const classifyContract = ({ description = CONTRACT, blocker = UNSTARTED_WEB, blockerPr = null, w = workWith(), prsFailed = new Map() } = {}) => classify({
  cards: [blocker, BLOCKED], edges: [], offMap: new Map(),
  descriptions: new Map([['CRM-94', description], ['CRM-29', 'Agrega la ruta.']]), viewer: { id: 'me', name: 'Me' },
  prs: { byKey: new Map(blockerPr ? [['CRM-29', [blockerPr]]] : []), failed: prsFailed, failedFor: new Map() }, work: w, config: CONFIG,
});

test('a contract gate holds the card while the provider has no PR, branch or worktree', () => {
  const out = classifyContract();
  assert.deepEqual(out.free.map(f => f.key), ['CRM-29']);
  const held = out.held.find(h => h.key === 'CRM-94');
  assert.equal(held.reason, 'contract-undefined');
  assert.match(held.detail, /^CRM-29 \(web-repo\) has no PR, branch or worktree yet \(Linear: Todo\): its contract is not defined/);
  assert.deepEqual(out.overdue.map(o => [o.key, o.reason]), [['CRM-94', 'contract-undefined']]);
  // A plain ship-after gate on the same unstarted card never holds it.
  const plain = classifyContract({ description: `Haz el chequeo.\n\n${gates({ after: ['CRM-29'] })}` });
  assert.deepEqual(plain.free.filter(f => f.key === 'CRM-94').map(f => [f.key, f.gates]), [['CRM-94', [{ kind: 'card', card: 'CRM-29', text: 'do not merge or deploy before CRM-29 is merged', work: null }]]]);
});

test('a contract gate frees the card once the provider\'s work exists in any form, and says where to read it', () => {
  const gateOf = out => {
    const free = out.free.find(f => f.key === 'CRM-94');
    assert.equal(free.base.kind, 'default');
    const [gate] = free.gates;
    assert.equal(gate.contract, true);
    return gate;
  };
  const draft = gateOf(classifyContract({ blockerPr: { ...WEB_PR, isDraft: true } }));
  assert.deepEqual(draft.work, { ...WEB_WORK, draft: true });
  assert.match(draft.use, /^build against the interface CRM-29 adds in its draft PR acme\/web#29 .*do not invent any of it, and flag in the PR what CRM-29 has not settled yet$/);
  const pushed = gateOf(classifyContract({ w: workWith({ heads: { 'user/crm-29-ruta': SHA } }) }));
  assert.deepEqual(pushed.work, {
    kind: 'branch', repo: 'web', branch: 'user/crm-29-ruta', path: '/src/web',
    read: ['git -C /src/web fetch origin user/crm-29-ruta', 'git -C /src/web diff origin/main...origin/user/crm-29-ruta'],
  });
  const tree = { repoDir: 'web', path: '/src/web-crm-29', branch: 'user/crm-29-ruta', kind: 'worktree' };
  const local = gateOf(classifyContract({ w: workWith({ local: [tree] }) }));
  assert.deepEqual(local.work, {
    kind: 'local', repo: 'web', branch: 'user/crm-29-ruta', path: '/src/web-crm-29', worktree: true,
    read: ['git -C /src/web-crm-29 diff origin/main...user/crm-29-ruta', 'git -C /src/web-crm-29 status --short', 'git -C /src/web-crm-29 diff HEAD'],
  });
  assert.match(local.use, /in its local worktree user\/crm-29-ruta at \/src\/web-crm-29 /);
  // A PR with a local worktree of its branch names both: the worktree may hold what is not pushed yet.
  const both = gateOf(classifyContract({ blockerPr: WEB_PR, w: workWith({ local: [tree] }) }));
  assert.deepEqual(both.work.local, { repo: 'web', branch: 'user/crm-29-ruta', path: '/src/web-crm-29', worktree: true });
  assert.equal(both.work.read[0], 'gh pr diff 29 --repo acme/web');
  // A branch of the gated card itself is never the provider's work.
  const own = workWith({ heads: { 'user/crm-94-crm-29': SHA }, local: [{ ...tree, branch: 'user/crm-94-crm-29', path: '/src/web-crm-94' }] });
  assert.equal(gateWork('CRM-29', { work: own, config: CONFIG, not: 'CRM-94' }), null);
  assert.equal(gateWork('CRM-29', { work: own, config: CONFIG }).kind, 'branch');
});

test('a merged or done provider leaves no contract gate, and a card that writes the contract out starts before it', () => {
  const gatesOf = out => out.free.filter(f => f.key === 'CRM-94').map(f => f.gates);
  assert.deepEqual(gatesOf(classifyContract({ blockerPr: { ...WEB_PR, state: 'MERGED', mergedAt: '2026-11-20T00:00:00Z' } })), [[]]);
  assert.deepEqual(gatesOf(classifyContract({ blocker: { ...BLOCKER, status: 'Done', statusType: 'completed' } })), [[]]);
  const [[gate]] = gatesOf(classifyContract({ description: `Haz el chequeo.\n\nContrato: GET /items/:id/attachment devuelve { url }.\n\n${gates({ contract: ['CRM-29'] })}` }));
  assert.deepEqual([gate.contract, gate.contractInCard, gate.work], [true, true, null]);
  assert.match(gate.use, /build against the contract written in this card \("Contrato"\)/);
});

test('a contract of a canceled, archived or unknown card never holds the card', () => {
  const off = state => classify({
    cards: [BLOCKED], edges: [], offMap: new Map(state ? [['CRM-29', { key: 'CRM-29', title: 'web-repo: Card CRM-29', labels: [], attachments: [], description: '', ...state }]] : []),
    descriptions: new Map([['CRM-94', CONTRACT]]), viewer: { id: 'me', name: 'Me' },
    prs: { byKey: new Map(), failed: new Map(), failedFor: new Map() }, work: workWith(), config: CONFIG,
  });
  for (const state of [{ state: { name: 'Canceled', type: 'canceled' } }, { state: { name: 'Todo', type: 'unstarted' }, archivedAt: '2026-11-01T00:00:00Z' }]) {
    assert.deepEqual(off(state).free.map(f => f.key), ['CRM-94'], JSON.stringify(state));
  }
  assert.equal(off({ state: { name: 'Todo', type: 'unstarted' } }).held[0].reason, 'contract-undefined');
  const unknown = off(null);
  assert.deepEqual(unknown.free.map(f => f.key), ['CRM-94']);
  assert.deepEqual(unknown.warnings.filter(w => w.kind === 'contract-unknown').map(w => w.message), ['CRM-94 uses the contract of CRM-29, but Linear has no such card']);
});

test('a failed read that could hide the provider\'s work leaves the card free and unverified, as for any blocker', () => {
  const out = classifyContract({ prsFailed: new Map([['acme/web', 'gh pr list --repo acme/web failed (1): offline']]) });
  assert.match(out.free.find(f => f.key === 'CRM-94').unverified, /CRM-29: gh pr list --repo acme\/web failed/);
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

test('restatedGates names only a gate whose ref is a card the card ships after', () => {
  const list = [
    { text: 'a', impact: 'gate', ref: 'linear:CRM-1' },
    { text: 'b', impact: 'gate', ref: 'linear:CRM-2' },
    { text: 'c', impact: 'design', ref: 'linear:CRM-1' },
    { text: 'd', impact: 'gate', ref: 'patch:app/x.patch' },
  ];
  assert.deepEqual(restatedGates(list, ['CRM-1'], 'notes.openDecisions'), [
    'notes.openDecisions[0] ("a") is a gate on CRM-1, which the card already ships after: drop it, the card gate for CRM-1 already covers it',
  ]);
  assert.deepEqual(restatedGates(list, []), []);
  assert.deepEqual(restatedGates(undefined, ['CRM-1']), []);
});
