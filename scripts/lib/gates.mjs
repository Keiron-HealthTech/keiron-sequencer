import { markers } from './next/text.mjs';
import { inOtherRepos } from './start/checkout.mjs';

// A blocks relation is a gate, not a code dependency, when the blocked card says it ships after the blocker, or when the
// two cards' work is all in different repos: the card needs none of the blocker's code, it only merges and deploys after.
// descriptionOf(key) gives a card's description; reposOf(key) its repo ids (repoIdsOf), empty when unknown.
export function gateKind({ from, to }, { descriptionOf, reposOf }) {
  if (markers(descriptionOf(to)).after.includes(from)) return 'ships-after';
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
