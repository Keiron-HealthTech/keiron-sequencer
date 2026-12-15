#!/usr/bin/env node
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fail, isEntry, ok, parseArgs, redacted } from './lib/cli.mjs';
import { gateLoops, gateRef, restatedGates } from './lib/gates.mjs';
import { readBack } from './lib/harvest-apply.mjs';
import { canonicalJson, descriptionHash, replaceNotesBlock, validateNotes } from './lib/harvest.mjs';
import { fetchDescriptions, fetchIssueState, fetchStartIssue, readLinearKey } from './lib/linear-fetch.mjs';
import { updateDescription } from './lib/linear-write.mjs';
import { markers } from './lib/next/text.mjs';
import { packStale, readPack } from './lib/packs.mjs';
import { validateRecord } from './lib/record.mjs';
import {
  buildRecord, cardPatch, carryPackAnswers, changedFields, checkOrders, checkStepNotes, derivedOf, givenOrders, harvestOrders, landed, nextDescription, normalizeInput,
  ownCommits, patchNameFor, priorFindingsFor, sameRecord, sizeOf, translate,
} from './lib/record-step.mjs';
import { writeSpikeRecord } from './lib/spike/build-record.mjs';
import { configPath, loadConfig } from './lib/spike/config.mjs';
import { gitRunner } from './lib/spike/exec.mjs';
import { dataDirFor, displayData, runDir, runIdAt, writeAtomic } from './lib/spike/home.mjs';
import { answeredOf } from './lib/spike/pack-answers.mjs';

const USAGE = [
  'usage: node scripts/record.mjs [<slug>] <CARD> --repo <repo dir> [--checkout <path>] [--head <ref>] [--from <sha>]',
  'usage: node scripts/record.mjs [<slug>] <CARD> --repo <repo dir> --input <input.json> [--checkout <path>] [--head <ref>] [--from <sha>] [--write]',
];

const SLUG = /^[0-9a-f]{12}$/i;
const CARD_KEY = /^[A-Z]+-\d+$/;
const NOTES_SCHEMA = 1;

const tilde = path => (path.startsWith(homedir() + '/') ? `~${path.slice(homedir().length)}` : path);
const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
const stop = (code, ...messages) => Object.assign(new Error(messages.join('\n')), { exitCode: code, messages });

export async function run(argv, { env = process.env, fetchImpl = fetch, keyFile, now = () => new Date(), home = dataDirFor(env), git = gitRunner(), userHome = homedir(), sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  const write = argv.includes('--write');
  const a = parseArgs(argv.filter(x => x !== '--write'), ['--input', '--repo', '--checkout', '--head', '--from']);
  const [slugArg, card] = a?.positional.length === 1 ? [null, a.positional[0]] : a?.positional ?? [];
  if (!a || ![1, 2].includes(a.positional.length) || (slugArg !== null && !SLUG.test(slugArg)) || !CARD_KEY.test(card ?? '') || !a.flags.repo
    || (write && !a.flags.input)) {
    return fail(2, ...USAGE);
  }
  const { key, reason } = readLinearKey(env, keyFile);
  if (!key) return fail(3, reason);
  try {
    const out = await record({ slug: slugArg?.toLowerCase() ?? null, card, flags: a.flags, write }, { fetchImpl, key, now, home, git, userHome, sleep });
    return redacted({ ...ok(out), code: out.status === 'incomplete' ? 4 : out.status === 'unverified' ? 6 : 0 }, key);
  } catch (e) {
    if (e.exitCode) return redacted({ ...fail(e.exitCode, ...(e.messages ?? [e.message])), ...(e.output ? { stdout: `${JSON.stringify(e.output)}\n` } : {}) }, key);
    return redacted(fail(1, /^Linear\b/.test(e.message) ? e.message : `internal error: ${e.message}`), key);
  }
}

function readInput(path) {
  try {
    return readJson(path);
  } catch (e) {
    throw stop(4, `cannot read the input ${tilde(path)}: ${e.message}`);
  }
}

function readLive(home, slug, card) {
  const path = join(home, slug, `${card}.json`);
  if (!existsSync(path)) return null;
  const live = readJson(path);
  const errors = validateRecord(live);
  if (errors.length) throw stop(4, `the live record ${tilde(path)} is invalid: ${errors.join('; ')}`);
  return live;
}

function readNotesEs(home, slug) {
  const path = join(home, slug, 'harvest', 'notes.es.json');
  if (!existsSync(path)) return { path, value: { schemaVersion: NOTES_SCHEMA, cards: {} } };
  const value = readJson(path);
  const errors = validateNotes(value);
  if (errors.length) throw stop(4, `${tilde(path)} is invalid: ${errors.join('; ')}`);
  return { path, value };
}

const patchFile = (home, slug, runId, name) => join(runDir(home, slug, runId), 'patches', name);

function readPatch(home, slug, runId, name) {
  try {
    return readFileSync(patchFile(home, slug, runId, name), 'utf8');
  } catch {
    return null;
  }
}

// A card whose project was never spiked has no record to keep: the step says so and changes nothing, so it can run after
// every push.
async function record({ slug: named, card, flags, write }, { fetchImpl, key, now, home, git, userHome, sleep }) {
  const issue = await fetchStartIssue(card, key, { fetchImpl });
  if (!issue) throw stop(4, `Linear has no card ${card}`);
  const slug = named ?? issue.project?.slugId?.toLowerCase() ?? null;
  if (named && issue.project?.slugId?.toLowerCase() !== named) throw stop(5, `${card} is in ${issue.project?.name ?? 'no project'} (${issue.project?.slugId ?? 'none'}), not in ${named}`);
  if (!slug) return { status: 'skipped', card, reason: `${card} has no Linear project, so it has no spike record` };
  if (!existsSync(join(home, slug))) return { status: 'skipped', card, slug, reason: `${issue.project.name} (${slug}) was never spiked: ${tilde(join(home, slug))} does not exist` };

  if (!existsSync(configPath(home))) throw stop(4, `no spike config at ${tilde(configPath(home))}`);
  const config = loadConfig(home, { userHome });
  const repoDir = flags.repo;
  const repo = config.repos[repoDir];
  if (!repo) throw stop(4, `${repoDir} is not a repo of the spike config (${Object.keys(config.repos).join(', ')})`);
  const cwd = flags.checkout ?? repo.checkout;
  const head = flags.head ?? 'HEAD';
  const live = readLive(home, slug, card);

  let commits;
  try {
    commits = ownCommits(git, { cwd, head, bound: `${repo.remote ?? 'origin'}/${repo.defaultBranch}`, card, from: flags.from ?? null });
  } catch (e) {
    if (e.exitCode) throw e;
    throw stop(4, `cannot read the commits of ${head} in ${tilde(cwd)}: ${e.message}`);
  }
  const commitsOut = { from: commits.from, head: commits.head, chosenBy: commits.chosenBy, list: commits.commits.map(c => ({ sha: c.sha, subject: c.subject })) };
  const pack = readPack(home, slug, card);
  const harvestPath = join(home, slug, 'harvest', 'harvest.json');
  let harvest = null;
  try {
    if (existsSync(harvestPath)) harvest = readJson(harvestPath);
  } catch (e) {
    throw stop(4, `cannot read ${tilde(harvestPath)}: ${e.message}`);
  }
  const decided = harvestOrders(harvest, card);
  const shipsAfter = [...new Set([...markers(issue.description, card).after, ...decided.map(o => o.card)])];
  // With no input the step only reads: what the session needs to write one.
  if (!flags.input) {
    const pick = (list, ...keys) => (list ?? []).map(x => Object.fromEntries(keys.filter(k => k in x).map(k => [k, x[k]])));
    return {
      status: 'needs-input', card, slug, title: issue.title, commits: commitsOut, shipsAfter, orders: decided,
      diff: `git -C ${cwd} diff ${commits.from} ${commits.head}`,
      live: live && {
        origin: live.origin, spikedAt: live.spikedAt,
        cases: pick(live.cases, 'given', 'when', 'then', 'source', 'ref'), decisions: pick(live.decisions, 'text', 'ref'),
        findings: pick(live.findings, 'kind', 'text', 'ref'), priorFindings: live.priorFindings ?? [],
        openDecisions: pick(live.openDecisions, 'text', 'impact', 'status', 'owner', 'ref'),
      },
      packAnswers: answeredOf(pack).map(q => ({ ref: `pack:${card}#${q.id}`, question: q.question, outcome: q.outcome })),
      block: replaceNotesBlock(issue.description, '').before,
    };
  }
  const input = readInput(flags.input);
  const patchName = patchNameFor(repoDir, card);
  const patchText = cardPatch(git, { cwd, from: commits.from, head: commits.head });
  if (!patchText) throw stop(4, `the card's commits (${commits.from.slice(0, 10)}..${commits.head.slice(0, 10)}) change nothing`);

  // A card built in more than one repo keeps the other repos' patches from the record the step wrote for them.
  const patchTexts = { [patchName]: patchText };
  const carriedFrom = live?.origin === 'existing-pr' ? live : null;
  for (const name of carriedFrom?.refs.patches ?? []) {
    if (name.split('/')[0] === repoDir) continue;
    const text = readPatch(home, slug, carriedFrom.refs.runId, name);
    if (text === null) throw stop(4, `the record's patch ${name} is missing from run ${carriedFrom.refs.runId}`);
    patchTexts[name] = text;
  }

  const { notes: given, given: es, drafts } = normalizeInput(input, { card, patchRef: `patch:${patchName}` });
  const noteErrors = [...checkStepNotes(given), ...checkOrders(input.orders, card, harvest)];
  if (noteErrors.length) throw stop(4, ...noteErrors);
  const found = givenOrders(input.orders);
  const orders = [...decided.filter(o => !found.some(f => f.card === o.card)), ...found];
  const restated = restatedGates(given.openDecisions, [...new Set([...shipsAfter, ...found.map(o => o.card)])]);
  if (restated.length) throw stop(4, ...restated);
  if (shipsAfter.length || (given.openDecisions ?? []).some(gateRef)) {
    const described = await fetchDescriptions(issue.project.id, key, { fetchImpl });
    const loops = gateLoops(card, new Map([...described].map(([k, v]) => [k, v.description])), given.openDecisions);
    if (loops.length) throw stop(4, ...loops);
  }
  const carried = carryPackAnswers(given, { card, answers: answeredOf(pack) });
  const prior = priorFindingsFor(live, carried.notes);
  const errors = [...carried.errors, ...prior.errors];
  if (errors.length) throw stop(4, ...errors);
  const notes = { ...carried.notes, priorFindings: prior.priorFindings };

  const rules = repo.risk ?? [];
  const derivedHere = derivedOf(git, repoDir, { cwd, rules, from: commits.from, head: commits.head, piiInLogs: notes.piiInLogs });
  const elsewhere = path => !path.startsWith(`${repoDir}/`);
  const derived = {
    riskAreas: [...derivedHere.riskAreas.map(a => ({ ...a, paths: [...a.paths] }))],
    newPaths: [...new Set([...derivedHere.newPaths, ...(carriedFrom?.novelty?.newPaths ?? []).filter(elsewhere)])].sort(),
  };
  for (const area of carriedFrom?.riskAreas ?? []) {
    const paths = area.paths.filter(elsewhere);
    if (!paths.length) continue;
    const mine = derived.riskAreas.find(x => x.kind === area.kind);
    if (mine) mine.paths = [...new Set([...mine.paths, ...paths])].sort();
    else derived.riskAreas.push({ kind: area.kind, paths });
  }
  derived.riskAreas.sort((x, y) => (x.kind < y.kind ? -1 : 1));

  const at = now();
  const runId = runIdAt(at);
  const repoNames = Object.fromEntries(Object.entries(config.repos).map(([dir, r]) => [dir, r.name ?? dir]));
  const built = buildRecord({
    card, title: issue.title, project: live?.project ?? { slug, name: issue.project.name }, live, notes,
    size: sizeOf(patchTexts, repoNames, card), derived, patches: Object.keys(patchTexts), url: issue.url, runId, spikedAt: at.toISOString(),
  });
  const invalid = validateRecord(built);
  if (invalid.length) throw stop(4, `the record for ${card} is invalid: ${invalid.join('; ')}`);

  const samePatches = Boolean(live) && canonicalJson([...live.refs.patches].sort()) === canonicalJson(Object.keys(patchTexts).sort())
    && Object.entries(patchTexts).every(([name, text]) => readPatch(home, slug, live.refs.runId, name) === text);
  const unchanged = sameRecord(live, built, samePatches);
  const effective = unchanged ? live : built;
  const changed = unchanged ? [] : [...changedFields(live, built), ...(live && !samePatches && !changedFields(live, built).includes('refs') ? ['patch text'] : [])];

  const notesEs = readNotesEs(home, slug);
  const current = notesEs.value.cards[card] ?? {};
  const t = translate(effective, es, current);
  const warnings = [];
  if (live && canonicalJson(live.riskAreas ?? null) !== canonicalJson(built.riskAreas)) warnings.push(`riskAreas move from ${canonicalJson(live.riskAreas ?? null)} to ${canonicalJson(built.riskAreas)}`);
  if (live && canonicalJson(live.novelty ?? null) !== canonicalJson(built.novelty)) warnings.push(`novelty moves from ${canonicalJson(live.novelty ?? null)} to ${canonicalJson(built.novelty)}`);
  if (pack && packStale(pack, { issue, record: effective }) === 'record') warnings.push(`the decision pack of ${card} was stamped against another record; next and start read it as stale, which does not matter once the card is built`);

  const recordPath = `${displayData(home, slug)}/${card}.json`;
  const historyPath = live && !unchanged ? `${displayData(home, slug)}/spike/history/${card}/${String(live.spikedAt).replaceAll(':', '-')}.json` : null;
  const base = {
    card, slug, title: issue.title,
    commits: commitsOut,
    record: {
      unchanged, changed, path: recordPath, history: historyPath, size: effective.size,
      patches: effective.refs.patches.map(p => `${displayData(home, slug)}/runs/${effective.refs.runId}/patches/${p}`),
    },
    packAnswers: { carried: carried.carried.map(id => `pack:${card}#${id}`) },
    translations: { written: t.written, reused: t.reused, missing: t.missing },
    drafts, warnings,
  };
  if (t.missing.length) return { status: 'incomplete', ...base, block: null, linear: { written: false } };

  const desc = nextDescription(issue.description, effective, t.cardNotes, orders);
  warnings.push(...desc.warnings);
  const nextCards = { ...current, ...t.cardNotes };
  const notesChanged = canonicalJson(nextCards) !== canonicalJson(current);
  const block = { changed: desc.changed, before: desc.before, after: desc.block };
  if (!write) return { status: 'dry-run', ...base, notesEs: { changed: notesChanged }, block, linear: { written: false } };

  if (!unchanged) {
    for (const [name, text] of Object.entries(patchTexts)) writeAtomic(patchFile(home, slug, runId, name), text);
    writeSpikeRecord(home, slug, built);
  }
  const newEdges = harvest ? (input.orders ?? []).filter(o => !harvest.edges?.some(e => e?.from === o.after && e.to === card))
    .map(o => ({ from: o.after, to: card, kind: o.kind, evidence: o.evidence, ref: `record ${card}` })) : [];
  if (newEdges.length) {
    copyFileSync(harvestPath, join(dirname(harvestPath), `harvest.before-record-${card}-${at.toISOString().replaceAll(':', '-')}.json`));
    writeAtomic(harvestPath, `${JSON.stringify({ ...harvest, edges: [...(harvest.edges ?? []), ...newEdges] }, null, 2)}\n`);
  }
  if (notesChanged) writeAtomic(notesEs.path, `${JSON.stringify({ ...notesEs.value, cards: { ...notesEs.value.cards, [card]: nextCards } }, null, 2)}\n`);
  if (!desc.changed) return { status: unchanged && !notesChanged ? 'unchanged' : 'written', ...base, notesEs: { changed: notesChanged }, block, linear: { written: false, reason: 'the block is already current' } };

  const stamp = at.toISOString().replaceAll(':', '-');
  const backup = join(home, slug, 'record', card, `${stamp}.json`);
  mkdirSync(dirname(backup), { recursive: true });
  writeAtomic(backup, `${JSON.stringify({
    card, issueId: issue.id, at: at.toISOString(), runId: effective.refs.runId,
    before: { descriptionHash: descriptionHash(issue.description), block: desc.before, notesEs: current },
    after: { block: desc.block, notesEs: nextCards },
  }, null, 2)}\n`);

  const fresh = await fetchIssueState(issue.id, key, { fetchImpl });
  if (descriptionHash(fresh?.description) !== descriptionHash(issue.description)) {
    throw stop(5, `${card}'s description changed while recording; nothing was written to Linear; run the step again (the record is already written)`);
  }
  await updateDescription(issue.id, desc.description, { apiKey: key, fetchImpl });
  const shows = state => { const l = landed(issue.description, state?.description, desc.block); return l.blockOk && l.restOk; };
  const after = await readBack(() => fetchIssueState(issue.id, key, { fetchImpl }), shows, sleep);
  const result = landed(issue.description, after?.description, desc.block);
  const verified = result.blockOk && result.restOk;
  const log = join(home, slug, 'harvest', 'applied.jsonl');
  mkdirSync(dirname(log), { recursive: true });
  appendFileSync(log, `${JSON.stringify({
    v: 1, run: `record-${card}@${at.toISOString()}`, at: at.toISOString(), op: `notes:${card}`, type: 'notes.replace',
    result: verified ? 'applied' : 'unverified', card, issueId: issue.id, before: { block: desc.before },
  })}\n`);
  return {
    status: verified ? 'written' : 'unverified', ...base, notesEs: { changed: notesChanged }, block,
    linear: { written: true, verified, ...(verified ? {} : { blockLanded: result.blockOk, restUnchanged: result.restOk }) }, backup: tilde(backup),
  };
}

if (isEntry(import.meta.url)) {
  const { code, stdout, stderr } = await run(process.argv.slice(2));
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  process.exitCode = code;
}
