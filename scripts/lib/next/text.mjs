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
// deploying, never a base to stack on. Harvest writes it for its deploy and gate edges.
const SHIPS_AFTER = new RegExp(`(?<![Nn]o )\\b[Ss]ale después de\\s+(${LIST})`, 'g');
// A contract gate is a ship-after edge whose card also builds against what the other card adds (a route, a queue message, an
// event): it may start only once that interface exists somewhere to read, or the card writes it out under "Contrato".
const USES_CONTRACT = new RegExp(`(?<![Nn]o )\\b[Uu]sa el contrato de\\s+(${LIST})`, 'g');
const WRITES_CONTRACT = /^[ \t]*(?:#{1,6}[ \t]*\**Contrato\b[^\n]*\n+[ \t]*[^\s#]|(?:[-*][ \t]+)?\**Contrato\**[ \t]*:\**[ \t]*\S)/m;

// Linear writes a card mention as an <issue> tag (MCP), a markdown link or a bare URL (GraphQL); each reads as its id. It
// also backslash-escapes markdown punctuation on save.
const plain = text => String(text ?? '').replace(/\\([[\]*_<>#()!|~`+.{}-])/g, '$1')
  .replace(ISSUE_TAG, '$1').replace(MENTION, '$1').replace(ISSUE_URL, '$1');
const idsIn = list => list.match(new RegExp(ID, 'g')) ?? [];

// Each line of this section is keyed on another card and speaks of that pair; only the gate line harvest writes (orderNote) is
// this card's order.
export const ORDER_HEADING = 'Orden con otras tarjetas';
const ORDER_HEAD = new RegExp(`^\\s*\\*\\*${ORDER_HEADING}\\*\\*\\s*$`);
// Linear can turn the bold key into a link outside the bold.
const ORDER_LINE = new RegExp(`^\\s*[-*]\\s+(?:\\*\\*(${ID})\\.\\*\\*|(${ID})\\*\\*\\.\\*\\*)\\s*(.*)$`);
const SECTION_END = /^\s*(?:\+\+\+|\*\*[^*].*\*\*)\s*$/;
const GATE_LINE = new RegExp(`^(?:([Ss]ale después de)|[Uu]sa el contrato de)\\s+(${LIST})`);

export function sections(description) {
  const own = [];
  const orders = [];
  const stray = [];
  let inOrder = false;
  for (const line of plain(description).split('\n')) {
    if (ORDER_HEAD.test(line)) { inOrder = true; continue; }
    if (inOrder && SECTION_END.test(line)) inOrder = false;
    if (!inOrder) { own.push(line); continue; }
    const m = line.match(ORDER_LINE);
    if (m) orders.push({ card: m[1] ?? m[2], text: m[3] });
    else if (line.trim()) stray.push(line.trim());
  }
  return { own: own.join('\n'), orders, stray };
}

function gateOf(text, card) {
  const m = text.match(GATE_LINE);
  const ids = m ? idsIn(m[2]) : [];
  return ids.length && ids.every(id => id === card) ? { card, contract: !m[1] } : null;
}

export function textEdges(descriptions) {
  const seen = new Map();
  const add = (from, to, phrase) => {
    if (from !== to && !seen.has(`${from}>${to}`)) seen.set(`${from}>${to}`, { from, to, phrase });
  };
  for (const [key, description] of descriptions) {
    const text = sections(description).own;
    for (const m of text.matchAll(BLOCKED_BY)) for (const id of idsIn(m[1])) add(id, key, m[0]);
    for (const m of text.matchAll(BLOCKS)) for (const id of idsIn(m[1])) add(key, id, m[0]);
  }
  return [...seen.values()];
}

export function markers(description, self = null) {
  const { own: text, orders } = sections(description);
  const gates = orders.map(o => gateOf(o.text, o.card)).filter(Boolean);
  const others = ids => [...new Set(ids)].filter(id => id !== self);
  const contract = others(gates.filter(g => g.contract).map(g => g.card));
  return {
    deferrable: /se puede diferir|carta elástica|\bdiferido\b/i.test(text),
    noPr: /\bno lleva PR\b/i.test(text),
    qaLive: [...new Set([...text.matchAll(QA_LIVE)].map(m => m[1]))],
    // Outside the gate line the phrase can be about another card.
    // A card it uses the contract of is one it ships after too, so every reader of after reads it as a gate.
    after: others(gates.map(g => g.card)),
    contract,
    writesContract: WRITES_CONTRACT.test(text),
  };
}

export const ORDER_WORDS = 'sale después de, usa el contrato de, depende de, espera a, necesita, bloquea, habilita or gates:';
export const orderPhrases = es => [BLOCKED_BY, BLOCKS, SHIPS_AFTER, USES_CONTRACT].flatMap(re => [...plain(es).matchAll(re)].map(m => m[0]));

// A rejected or removed pair has no relation, so only an edge's note may be the gate line (gate).
export function orderNoteProblems(es, card, other, { gate = false } = {}) {
  const text = plain(es);
  if (gate && gateOf(text, other)) return [];
  const prefixes = new Set([card, other].map(k => String(k).split('-')[0]));
  const strangers = [...new Set(idsIn(text))].filter(id => id !== card && id !== other && prefixes.has(id.split('-')[0]));
  const phrases = orderPhrases(text);
  return [
    ...(strangers.length ? [`names ${strangers.join(', ')}, which is neither ${card} nor ${other}`] : []),
    ...(phrases.length ? [`uses an order phrase next reads (${phrases.map(p => `"${p}"`).join(', ')})`] : []),
  ];
}
