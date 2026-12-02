const ID = '[A-Z][A-Z0-9]*-\\d+';
const LIST = `${ID}(?:\\s*(?:,|\\by\\b|\\band\\b|/)\\s*${ID})*`;
// Only the first letter of a phrase may change case: an `i` flag would also read "tabla-2" as a card id.
const BLOCKED_BY = new RegExp(`(?<![Nn]o )\\b(?:[Dd]epende de|[Ee]spera a|[Nn]ecesita)\\s+(${LIST})`, 'g');
const BLOCKS = new RegExp(`(?:(?<![Nn]o )\\b(?:[Bb]loquea|[Hh]abilita)\\s+|\\b[Gg]ates:\\s*)(${LIST})`, 'g');
const ISSUE_TAG = /<issue\b[^>]*\blabel="([^"]+)"[^>]*\/?>(?:<\/issue>)?/g;
const MENTION = new RegExp(`\\[(${ID})\\]\\(<?https?://linear\\.app/[^)\\s>]*>?\\)`, 'g');
const ISSUE_URL = new RegExp(`https?://linear\\.app/[^/\\s]+/issue/(${ID})(?:/[^\\s)>]*)?`, 'g');
const QA_LIVE = new RegExp(`(${ID})\\s+deployado en QA`, 'g');
// A card that only ships after another needs none of its code: the blocks relation between them is a gate on merging and
// deploying, never a base to stack on. Harvest writes it for its deploy and gate edges; a person can write it too.
const SHIPS_AFTER = new RegExp(`(?<![Nn]o )\\b[Ss]ale después de\\s+(${LIST})`, 'g');
// A contract gate is a ship-after edge whose card also builds against what the other card adds (a route, a queue message, an
// event): it may start only once that interface exists somewhere to read, or the card writes it out under "Contrato".
const USES_CONTRACT = new RegExp(`(?<![Nn]o )\\b[Uu]sa el contrato de\\s+(${LIST})`, 'g');
const WRITES_CONTRACT = /^[ \t]*(?:#{1,6}[ \t]*\**Contrato\b[^\n]*\n+[ \t]*[^\s#]|(?:[-*][ \t]+)?\**Contrato\**[ \t]*:\**[ \t]*\S)/m;

// Linear writes a card mention as an <issue> tag (MCP), a markdown link or a bare URL (GraphQL); each reads as its id.
const plain = text => String(text ?? '').replace(ISSUE_TAG, '$1').replace(MENTION, '$1').replace(ISSUE_URL, '$1');
const idsIn = list => list.match(new RegExp(ID, 'g')) ?? [];

export function textEdges(descriptions) {
  const seen = new Map();
  const add = (from, to, phrase) => {
    if (from !== to && !seen.has(`${from}>${to}`)) seen.set(`${from}>${to}`, { from, to, phrase });
  };
  for (const [key, description] of descriptions) {
    const text = plain(description);
    for (const m of text.matchAll(BLOCKED_BY)) for (const id of idsIn(m[1])) add(id, key, m[0]);
    for (const m of text.matchAll(BLOCKS)) for (const id of idsIn(m[1])) add(key, id, m[0]);
  }
  return [...seen.values()];
}

export function markers(description) {
  const text = plain(description);
  return {
    deferrable: /se puede diferir|carta elástica|\bdiferido\b/i.test(text),
    noPr: /\bno lleva PR\b/i.test(text),
    qaLive: [...new Set([...text.matchAll(QA_LIVE)].map(m => m[1]))],
    // A card it uses the contract of is one it ships after too, so every reader of after reads it as a gate.
    after: [...new Set([...text.matchAll(SHIPS_AFTER), ...text.matchAll(USES_CONTRACT)].flatMap(m => idsIn(m[1])))],
    contract: [...new Set([...text.matchAll(USES_CONTRACT)].flatMap(m => idsIn(m[1])))],
    writesContract: WRITES_CONTRACT.test(text),
  };
}
