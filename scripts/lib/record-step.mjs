import { canonicalJson, caseSource, normalizeDescription, orderNote, renderNotesBlock, replaceNotesBlock, textSource, unlinked, withoutNotesBlock } from './harvest.mjs';
import { cardSizes } from './patch-stats.mjs';
import { canonicalRecord, validateRecord } from './record.mjs';
import { ORDER_HEADING as ORDER_TITLE, ORDER_WORDS, orderNoteProblems, orderPhrases } from './next/text.mjs';
import { checkNotes } from './spike/build-record.mjs';
import { deriveRepo, mergeRiskAreas, riskAreas } from './spike/derive.mjs';
import { checkPackAnswers, packRef } from './spike/pack-answers.mjs';
import { DIFF, cardPatchName } from './spike/snapshot.mjs';
import { titleTag } from './start/checkout.mjs';

// The record step: after a card's PR is pushed, the calling session hands over what was built (cases, decisions, open
// decisions with their impact, findings, the Spanish text) and this keeps the books, so the card's spike record and its
// agent notes say what the PR does instead of what the spike guessed.

const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isText = v => typeof v === 'string' && v.trim() !== '';
const refusal = (code, message, extra = {}) => Object.assign(new Error(message), { exitCode: code, ...extra });

// The card's own commits are the ones at the tip of head whose subject carries its key, as (CRM-1) or [CRM-1]; the patch
// starts at the parent of the oldest. A stacked base's commits, even ones the base branch has since rewritten, carry
// another key and stay out. A commit of the card below a commit of another card is refused rather than guessed.
export function ownCommits(git, { cwd, head, bound, card, from = null }) {
  const headSha = git(['rev-parse', '--verify', `${head}^{commit}`], { cwd }).trim();
  if (from) {
    const fromSha = git(['rev-parse', '--verify', `${from}^{commit}`], { cwd }).trim();
    try {
      git(['merge-base', '--is-ancestor', fromSha, headSha], { cwd });
    } catch {
      throw refusal(4, `--from ${from} is not an ancestor of ${head}`);
    }
    const commits = logOf(git, { cwd, range: [headSha, `^${fromSha}`] });
    return { from: fromSha, head: headSha, commits, chosenBy: 'from' };
  }
  const listed = logOf(git, { cwd, range: [headSha, `^${bound}`] });
  const tag = titleTag(card);
  const tip = [];
  for (const c of listed) {
    if (!tag.test(c.subject)) break;
    tip.push(c);
  }
  if (!tip.length) {
    throw refusal(4, `no commit at the tip of ${head} carries (${card}) in its subject; pass --from <the commit before the card's first one>`);
  }
  const below = listed.slice(tip.length).filter(c => tag.test(c.subject));
  if (below.length) {
    throw refusal(4, `${below.map(c => c.sha.slice(0, 10)).join(', ')} carries (${card}) but sits below ${listed[tip.length].sha.slice(0, 10)} `
      + `("${listed[tip.length].subject}"), a commit of another change; pass --from <the commit before the card's first one>`);
  }
  const oldest = tip.at(-1);
  if (oldest.parents.length !== 1) throw refusal(4, `${oldest.sha.slice(0, 10)}, the card's oldest commit, is a merge; pass --from`);
  return { from: oldest.parents[0], head: headSha, commits: tip, chosenBy: 'subject' };
}

function logOf(git, { cwd, range }) {
  const out = git(['log', '--first-parent', '--format=%H%x1f%P%x1f%s%x1e', ...range], { cwd });
  return out.split('\x1e').map(s => s.trim()).filter(Boolean).map(line => {
    const [sha, parents, subject] = line.split('\x1f');
    return { sha, parents: parents.split(' ').filter(Boolean), subject };
  });
}

export const cardPatch = (git, { cwd, from, head }) => git([...DIFF, from, head], { cwd });

// What the paths of the change say, derived the way a spike derives them; the attested pii paths come from the session.
export function derivedOf(git, repoDir, { cwd, rules, from, head, piiInLogs = [] }) {
  const d = deriveRepo(git, repoDir, { cwd, rules, startTree: from, endTree: head });
  return { riskAreas: mergeRiskAreas([d.riskAreas, riskAreas(null, [], [], piiInLogs)]), newPaths: d.newPaths };
}

// A ref written as "patch" names the card's patch in this repo; a case with no source is the patch's.
export function normalizeInput(input, { card, patchRef }) {
  if (!isObject(input)) throw refusal(4, 'the input must be a JSON object');
  const expand = ref => (ref === undefined || ref === 'patch' ? patchRef : ref);
  const esOf = [];
  const strip = (kind, item, i) => {
    if (!isObject(item)) return item;
    const { es, ...rest } = item;
    if (es !== undefined) esOf.push({ kind, index: i, es });
    return rest;
  };
  const list = v => (v === undefined ? [] : v);
  const notes = {
    scope: input.scope ?? { complete: true, note: null },
    cases: Array.isArray(input.cases) ? input.cases.map((c, i) => strip('case', isObject(c) ? { source: 'patch', ...c, ref: expand(c.ref) } : c, i)) : input.cases,
    decisions: Array.isArray(input.decisions) ? input.decisions.map((d, i) => strip('decision', isObject(d) ? { ...d, ref: expand(d.ref) } : d, i)) : input.decisions,
    findings: Array.isArray(input.findings) ? input.findings.map(f => (isObject(f) ? { ...f, ref: expand(f.ref) } : f)) : list(input.findings),
    priorFindings: Array.isArray(input.priorFindings) ? input.priorFindings.map(p => (isObject(p) ? { ...p, ref: expand(p.ref) } : p)) : list(input.priorFindings),
    openDecisions: Array.isArray(input.openDecisions)
      ? input.openDecisions.map((d, i) => strip('openDecision', isObject(d) ? { status: 'open', owner: 'people', eliminated: [], ref: `linear:${card}`, ...d } : d, i))
      : input.openDecisions,
    ...(input.packAnswers !== undefined ? { packAnswers: input.packAnswers } : {}),
    piiInLogs: list(input.piiInLogs),
    engram: list(input.engram),
  };
  return { notes, given: esOf, drafts: draftsOf(input.drafts) };
}

// Comments and new cards are never sent: they come back as drafts for the user.
function draftsOf(drafts) {
  if (drafts === undefined) return { comments: [], newCards: [] };
  if (!isObject(drafts)) throw refusal(4, 'drafts must be an object with comments and newCards');
  const comments = drafts.comments ?? [];
  const newCards = drafts.newCards ?? [];
  if (!Array.isArray(comments) || !comments.every(c => isObject(c) && isText(c.text))) throw refusal(4, 'drafts.comments must be a list of { card?, text }');
  if (!Array.isArray(newCards) || !newCards.every(c => isObject(c) && isText(c.title))) throw refusal(4, 'drafts.newCards must be a list of { title, description, ... }');
  return { comments, newCards };
}

const sentence = text => (/[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`);

// An answered pack question is settled: a decision the session wrote with its pack ref records it, a question the session
// reopened (packAnswers now o<n>, with the user's call) stays open, and every other one is carried as a decision here.
export function carryPackAnswers(notes, { card, answers }) {
  const decisions = [...notes.decisions];
  const given = new Map((Array.isArray(notes.packAnswers) ? notes.packAnswers : []).map(e => [e?.id, e]));
  const carried = [];
  const entries = [];
  for (const a of answers) {
    const ref = packRef(card, a.id);
    const entry = given.get(a.id);
    if (entry && /^o\d+$/.test(String(entry.now))) { entries.push(entry); continue; }
    let at = decisions.findIndex(d => d?.ref === ref);
    if (at === -1) {
      decisions.push({ text: sentence(a.outcome), ref });
      at = decisions.length - 1;
      carried.push(a.id);
    }
    entries.push({ ...(entry ?? {}), id: a.id, now: `d${at + 1}` });
  }
  const out = { ...notes, decisions, ...(answers.length ? { packAnswers: entries } : {}) };
  return { notes: out, carried, errors: checkPackAnswers(out, { card, answers }) };
}

// A previous finding the session no longer states needs an outcome. One from a record this step wrote keeps the outcomes
// that record carried, so pushing again does not lose them; the session's own outcome for the same text wins.
export function priorFindingsFor(live, notes) {
  const stated = new Set((notes.findings ?? []).map(f => f?.text));
  const given = notes.priorFindings ?? [];
  const givenText = new Set(given.map(p => p?.text));
  const errors = (live?.findings ?? []).filter(f => !stated.has(f.text) && !givenText.has(f.text))
    .map(f => `priorFindings: the previous record's finding "${f.text}" is no longer stated: repeat it in findings if it holds, or list it in priorFindings with outcome resolved or wrong`);
  const carried = live?.origin === 'existing-pr' ? (live.priorFindings ?? []).filter(p => !givenText.has(p.text)) : [];
  return { priorFindings: [...carried, ...given], errors };
}

// The record of what was built, in the shape a spike writes. alias and the lifecycle fields are kept from the live record;
// the effort and timeBox of a spike do not exist for code that was not spiked.
export function buildRecord({ card, title, project, live, notes, size, derived, patches, url, runId, spikedAt }) {
  return {
    schemaVersion: 1,
    card,
    title,
    project,
    origin: 'existing-pr',
    spikedAt,
    archived: live?.archived ?? null,
    supersededBy: live?.supersededBy ?? null,
    alias: live?.alias ?? { splitFrom: null, mergedInto: null },
    scope: notes.scope,
    size,
    effort: null,
    fixups: { received: [], caused: [] },
    cases: notes.cases.map((c, i) => ({ id: `c${i + 1}`, ...c })),
    decisions: notes.decisions,
    findings: notes.findings,
    priorFindings: notes.priorFindings,
    openDecisions: notes.openDecisions,
    ...(notes.packAnswers !== undefined ? { packAnswers: notes.packAnswers } : {}),
    riskAreas: derived.riskAreas,
    novelty: { newPaths: derived.newPaths },
    refs: { engram: notes.engram, patches: [...patches].sort(compare), linear: url, runId },
  };
}

export function sizeOf(patchTexts, repoNames, card) {
  const names = Object.keys(patchTexts);
  const patchMap = {
    cards: { [card]: {} },
    repos: Object.fromEntries(names.map(n => n.split('/')[0]).map(dir => [dir, repoNames[dir] ?? dir])),
    patches: Object.fromEntries(names.map(n => [n, { kind: 'card', cards: [card] }])),
  };
  return cardSizes(patchMap, name => patchTexts[name])[card];
}

// What a run stamps in its own name (when, and which run) is not something the record learned.
const unstamped = r => {
  const { spikedAt: _, refs, ...rest } = canonicalRecord(r);
  const { runId: __, ...keptRefs } = refs ?? {};
  return { ...rest, refs: keptRefs };
};

// The top-level fields that differ, the run's stamp aside; a live record that is not there differs in every field.
export function changedFields(live, next) {
  if (!live) return Object.keys(canonicalRecord(next));
  const a = unstamped(live);
  const b = unstamped(next);
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(k => canonicalJson(a[k] ?? null) !== canonicalJson(b[k] ?? null));
}

export const sameRecord = (live, next, samePatches) => Boolean(live) && samePatches && !changedFields(live, next).length;

export const validateBuilt = record => validateRecord(record);

export const checkStepNotes = notes => [
  ...checkNotes(notes),
  ...(Array.isArray(notes.openDecisions) ? notes.openDecisions : []).flatMap((d, i) => (isObject(d) && d.impact === 'gate' && !isText(d.evidence)
    ? [`notes.openDecisions[${i}].evidence: a gate needs the file read, command or query run that shows its outcome`]
    : [])),
  ...(Array.isArray(notes.openDecisions) ? notes.openDecisions : []).flatMap((d, i) => (isObject(d) && d.impact === 'gate' && !('type' in d)
    ? [`notes.openDecisions[${i}].type: a gate needs its type, env or other`]
    : [])),
];

const NOTE_KINDS = [['case', 'cases', 'c'], ['decision', 'decisions', 'd'], ['openDecision', 'openDecisions', 'o']];
const sourceOf = (kind, item) => (kind === 'case' ? caseSource(item) : textSource(item));

// The Spanish text of every item the block publishes: the session's when it gave one, else a translation the card already
// has for the same source text, under whatever id it held. An item with neither is missing.
export function translate(record, given, current = {}) {
  const bySource = new Map(Object.values(current).filter(t => isObject(t) && isText(t.es)).map(t => [t.source, t.es]));
  const givenAt = new Map(given.map(g => [`${g.kind}:${g.index}`, g.es]));
  const cardNotes = {};
  const missing = [];
  const reused = [];
  const written = [];
  for (const [kind, field, prefix] of NOTE_KINDS) {
    (record[field] ?? []).forEach((item, i) => {
      const id = `${prefix}${i + 1}`;
      const source = sourceOf(kind, item);
      const es = givenAt.get(`${kind}:${i}`);
      const phrases = orderPhrases(isText(es) ? es : bySource.get(source) ?? '');
      if (phrases.length) {
        missing.push({ id, kind, reason: `its es states an order (${phrases.map(p => `"${p}"`).join(', ')}), which only the order section may hold: reword it without ${ORDER_WORDS}` });
      } else if (isText(es)) {
        if (/[\r\n]/.test(es) || es.includes('+++') || /^\s*#/.test(es)) missing.push({ id, kind, reason: 'its es must be one line, with no +++ and no heading' });
        else { cardNotes[id] = { source, es: es.trim() }; written.push(id); }
      } else if (bySource.has(source)) {
        cardNotes[id] = { source, es: bySource.get(source) };
        reused.push(id);
      } else {
        missing.push({ id, kind, text: item.text ?? `${item.given} / ${item.when} / ${item.then}`, reason: 'no es given and no translation of the same text' });
      }
    });
  }
  return { cardNotes, missing, reused, written };
}

const ORDER_HEADING = `**${ORDER_TITLE}**`;
const ORDER_LINE = /^- \*\*([A-Z]+-\d+)\.\*\* (.+)$/;

// The order notes harvest put in the current block, kept as they are: this step says what the card builds, not how it
// orders with others, and a "Sale después de" line is a gate next reads.
export function ordersOf(block) {
  if (!block) return [];
  const lines = normalizeDescription(block).split('\n');
  const at = lines.findIndex(l => l.trim() === ORDER_HEADING);
  if (at === -1) return [];
  const out = [];
  for (const line of lines.slice(at + 1)) {
    if (line.trim() === '+++' || /^\*\*.+\*\*$/.test(line.trim())) break;
    const m = line.match(ORDER_LINE);
    if (m) out.push({ card: m[1], es: m[2] });
  }
  return out;
}

const ORDER_KINDS = ['deploy', 'contract'];
const CARD_KEY = /^[A-Z]+-\d+$/;

// Harvest writes no notes on a started card unless harvest.writeStarted names it, so an order it decided reaches the card here.
export function harvestOrders(harvest, card) {
  return (harvest?.edges ?? [])
    .filter(e => e?.to === card && e.kind !== 'code' && !e.hold && CARD_KEY.test(e.from ?? ''))
    .map(e => ({ card: e.from, es: orderNote(e.kind, e.from) }));
}

export function checkOrders(orders, card, harvest) {
  if (orders === undefined) return [];
  if (!Array.isArray(orders)) return ['orders must be a list of { after, kind, evidence }'];
  return orders.flatMap((o, i) => {
    const at = `orders[${i}]`;
    if (!isObject(o)) return [`${at} must be an object`];
    const errors = [];
    if (!CARD_KEY.test(o.after ?? '') || o.after === card) errors.push(`${at}.after: a card key other than ${card}`);
    if (!ORDER_KINDS.includes(o.kind)) errors.push(`${at}.kind: one of ${ORDER_KINDS.join(', ')}`);
    if (!isText(o.evidence)) errors.push(`${at}.evidence: the file read or the call that shows the order`);
    const code = (harvest?.edges ?? []).some(e => e?.from === o.after && e.to === card && e.kind === 'code');
    if (code) errors.push(`${at}: harvest.json has ${o.after} -> ${card} as a code edge; a card that needs the other's code is stacked on it, not ordered`);
    return errors;
  });
}

export const givenOrders = orders => (orders ?? []).map(o => ({ card: o.after, es: orderNote(o.kind, o.after) }));

export function orderWarnings(card, orders) {
  return orders.flatMap(o => {
    const problems = orderNoteProblems(o.es, card, o.card, { gate: true });
    return problems.length ? [`the order note on ${o.card} in ${card}'s agent notes ${problems.join(' and ')}: reword it in Linear and in its harvest entry to say only why the two need no relation`] : [];
  });
}

// The card's description with only its agent notes block replaced; the text people wrote goes back unchanged, kept from
// becoming links the way harvest keeps it.
export function nextDescription(current, record, cardNotes, extra = []) {
  const found = replaceNotesBlock(current, '');
  if (found.count > 1) throw refusal(5, `the description has ${found.count} agent notes blocks; leave one by hand`);
  if (found.unterminated) throw refusal(5, 'the description has an agent notes header with no closing +++; fix it by hand');
  const ordered = new Set(extra.map(o => o.card));
  const orders = [...ordersOf(found.before).filter(o => !ordered.has(o.card)), ...extra];
  const block = renderNotesBlock(record, cardNotes, orders);
  const next = replaceNotesBlock(current, block);
  const changed = found.before === null || normalizeDescription(found.before) !== normalizeDescription(block);
  return { before: found.before, block, description: unlinked(next.description), changed, warnings: orderWarnings(record.card, orders) };
}

// The write landed when the block reads as the new one and the rest reads as it did.
export function landed(before, after, block) {
  const found = replaceNotesBlock(after ?? '', '');
  const blockOk = found.count === 1 && !found.unterminated && normalizeDescription(found.before) === normalizeDescription(block);
  const restOk = normalizeDescription(withoutNotesBlock(after)) === normalizeDescription(withoutNotesBlock(before));
  return { blockOk, restOk };
}

export const patchNameFor = (repoDir, card) => `${repoDir}/${cardPatchName(card, 'existing-pr')}`;
