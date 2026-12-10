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

// after: markers(description, card).after of the card the open decisions belong to.
export function restatedGates(openDecisions, after, path = 'openDecisions') {
  if (!Array.isArray(openDecisions) || !after?.length) return [];
  return openDecisions.flatMap((d, i) => {
    const key = d?.impact === 'gate' && typeof d.ref === 'string' ? /^linear:([A-Z]+-\d+)$/.exec(d.ref)?.[1] : null;
    if (!key || !after.includes(key)) return [];
    return [`${path}[${i}] ("${d.text}") is a gate on ${key}, which the card already ships after: drop it, the card gate for ${key} already covers it`];
  });
}
