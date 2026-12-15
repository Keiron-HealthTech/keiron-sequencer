import { cycles } from './graph.mjs';
import { markers } from './next/text.mjs';
import { inOtherRepos } from './start/checkout.mjs';

// A blocks relation is a gate, not a code dependency, when the blocked card says it ships after the blocker, or when the
// two cards' work is all in different repos: the card needs none of the blocker's code, it only merges and deploys after.
// descriptionOf(key) gives a card's description; reposOf(key) its repo ids (repoIdsOf), empty when unknown.
export function gateKind({ from, to }, { descriptionOf, reposOf }) {
  if (markers(descriptionOf(to), to).after.includes(from)) return 'ships-after';
  if (inOtherRepos(reposOf(to), reposOf(from))) return 'other-repo';
  return null;
}

export function splitGates(edges, ctx) {
  const code = [];
  const gates = [];
  for (const e of edges) {
    const kind = gateKind(e, ctx);
    if (kind) gates.push({ from: e.from, to: e.to, kind });
    else code.push(e);
  }
  return { code, gates };
}

export const gateRef = d => (d?.impact === 'gate' && typeof d.ref === 'string' ? /^linear:([A-Z]+-\d+)$/.exec(d.ref)?.[1] ?? null : null);

// after: markers(description, card).after of the card the open decisions belong to.
export function restatedGates(openDecisions, after, path = 'openDecisions') {
  if (!Array.isArray(openDecisions) || !after?.length) return [];
  return openDecisions.flatMap((d, i) => {
    const key = gateRef(d);
    if (!key || !after.includes(key)) return [];
    return [`${path}[${i}] ("${d.text}") is a gate on ${key}, which the card already ships after: drop it, the card gate for ${key} already covers it`];
  });
}

// descriptions: every card of the project, key → description.
export function gateLoops(card, descriptions, openDecisions = []) {
  const waits = [...descriptions].flatMap(([key, d]) => markers(d, key).after.map(from => ({ from, to: key, why: 'its order line' })));
  (openDecisions ?? []).forEach((d, i) => {
    const key = gateRef(d);
    if (key && key !== card) waits.push({ from: key, to: card, why: `openDecisions[${i}]` });
  });
  const keys = [...new Set(waits.flatMap(w => [w.from, w.to]))];
  return cycles(keys.map(key => ({ key })), waits).filter(group => group.includes(card)).map(group => {
    const inside = waits.filter(w => group.includes(w.from) && group.includes(w.to)).map(w => `${w.to} ships after ${w.from} (${w.why})`);
    return `the gates close a loop among ${group.join(', ')}: ${inside.sort().join(', ')}; fix the order line in Linear or drop the decision gate so one of them stops waiting`;
  });
}
