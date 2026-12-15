import { test } from 'node:test';
import assert from 'node:assert/strict';
import { markers, orderNoteProblems, textEdges } from '../scripts/lib/next/text.mjs';
import { guardNetwork } from './helpers/no-network.mjs';

guardNetwork();

const pairs = edges => edges.map(e => [e.from, e.to]).sort((a, b) => `${a}`.localeCompare(`${b}`));
const edgesOf = entries => pairs(textEdges(new Map(entries)));

test('each "depends on" phrase makes the named card block this one', () => {
  assert.deepEqual(edgesOf([['CRM-1', 'Depende de CRM-2. Necesita CRM-3, y espera a CRM-4. necesita CRM-5']]),
    [['CRM-2', 'CRM-1'], ['CRM-3', 'CRM-1'], ['CRM-4', 'CRM-1'], ['CRM-5', 'CRM-1']]);
});

test('each "blocks" phrase makes this card block the named one', () => {
  assert.deepEqual(edgesOf([['CRM-4', 'Esto bloquea CRM-5 y habilita CRM-6.\nGates: CRM-7']]),
    [['CRM-4', 'CRM-5'], ['CRM-4', 'CRM-6'], ['CRM-4', 'CRM-7']]);
});

test('several ids after one phrase each count', () => {
  assert.deepEqual(edgesOf([['CRM-1', 'Depende de CRM-2 y CRM-3'], ['CRM-9', 'Gates: CRM-4, CRM-5 / CRM-6']]),
    [['CRM-2', 'CRM-1'], ['CRM-3', 'CRM-1'], ['CRM-9', 'CRM-4'], ['CRM-9', 'CRM-5'], ['CRM-9', 'CRM-6']]);
});

test('a Linear issue tag counts as its label', () => {
  assert.deepEqual(edgesOf([['CRM-1', 'Depende de <issue id="u-9" label="CRM-9" title="x"/>']]), [['CRM-9', 'CRM-1']]);
});

test('prose without a phrase is no dependency, and a card naming itself is ignored', () => {
  assert.deepEqual(edgesOf([['CRM-1', 'Ver CRM-5, como en CRM-6. Depende de CRM-1']]), []);
});

test('the same dependency written twice, or on both cards, counts once', () => {
  assert.deepEqual(edgesOf([['CRM-1', 'Depende de CRM-2. Necesita CRM-2'], ['CRM-2', 'Habilita CRM-1']]), [['CRM-2', 'CRM-1']]);
});

test('markers read deferrable, No lleva PR and deployado en QA', () => {
  assert.deepEqual(markers('Carta elástica. No lleva PR. CRM-3 deployado en QA'), { deferrable: true, noPr: true, qaLive: ['CRM-3'], after: [], contract: [], writesContract: false });
  assert.deepEqual(markers('Se puede diferir'), { deferrable: true, noPr: false, qaLive: [], after: [], contract: [], writesContract: false });
  assert.deepEqual(markers('Diferido hasta enero'), { deferrable: true, noPr: false, qaLive: [], after: [], contract: [], writesContract: false });
  assert.deepEqual(markers('Necesita CRM-8 deployado en QA y CRM-9 deployado en QA'), { deferrable: false, noPr: false, qaLive: ['CRM-8', 'CRM-9'], after: [], contract: [], writesContract: false });
  assert.deepEqual(markers(''), { deferrable: false, noPr: false, qaLive: [], after: [], contract: [], writesContract: false });
});

test('a Linear mention link or a bare Linear issue URL counts as its id', () => {
  assert.deepEqual(edgesOf([
    ['CRM-1', 'Depende de [CRM-8](https://linear.app/x/issue/CRM-8)'],
    ['CRM-2', 'Depende de [CRM-9](<https://linear.app/x/issue/CRM-9/some-title>)'],
    ['CRM-3', 'Necesita https://linear.app/x/issue/CRM-7/slug para seguir'],
  ]), [['CRM-7', 'CRM-3'], ['CRM-8', 'CRM-1'], ['CRM-9', 'CRM-2']]);
  assert.deepEqual(markers('[CRM-4](https://linear.app/x/issue/CRM-4) deployado en QA').qaLive, ['CRM-4']);
});

test('a negated phrase is no dependency', () => {
  assert.deepEqual(edgesOf([['CRM-1', 'No depende de CRM-2. no necesita CRM-3. Esto no bloquea CRM-4 ni habilita nada']]), []);
});

// A note on CRM-14 for its rejected pair with CRM-57, as Linear stores it, that speaks of CRM-16's order.
const CRM_14 = [
  'Texto de la tarjeta.', '', '+++ Notas del agente', '', '**Casos de aceptación**', '', '* **c1.** Un caso.', '',
  '**Orden con otras tarjetas**', '',
  '* **CRM-57.** CRM-57 no depende de CRM-14: lee solo la tabla vieja. La otra mitad (CRM-16) sale después de CRM-14 y CRM-19.',
  '', '+++',
].join('\n');

test('an order note about another pair is never the card\'s own order', () => {
  const m = markers(CRM_14, 'CRM-14');
  assert.deepEqual([m.after, m.contract], [[], []]);
  assert.deepEqual(edgesOf([['CRM-14', CRM_14]]), []);
  const blocking = CRM_14.replace('no depende de CRM-14', 'depende de CRM-19 y bloquea CRM-16');
  assert.deepEqual(edgesOf([['CRM-14', blocking]]), []);
});

test('only the gate line harvest writes under the order heading is a gate, escaped or not; the card\'s own text never is', () => {
  const block = [
    'Sale después de CRM-1. Usa el contrato de CRM-4. Depende de CRM-2.', '', '+++ Notas del agente', '', '\\*\\*Orden con otras tarjetas\\*\\*', '',
    '* \\*\\*CRM-9.\\*\\* Sale después de CRM-9: no necesita su código.',
    '- **CRM-8.** Usa el contrato de CRM-8: construye contra la ruta que esa tarjeta agrega.',
    '- **CRM-7.** Sale después de CRM-6: no necesita su código.',
    '', '+++', 'Bloquea CRM-5.',
  ].join('\n');
  const m = markers(block, 'CRM-3');
  assert.deepEqual([m.after, m.contract], [['CRM-9', 'CRM-8'], ['CRM-8']]);
  assert.deepEqual(edgesOf([['CRM-3', block]]), [['CRM-2', 'CRM-3'], ['CRM-3', 'CRM-5']]);
});

test('a gate line whose key Linear turned into a link or a mention still counts', () => {
  const url = 'https://linear.app/x/issue/CRM-19/web';
  for (const key of [`[CRM-19](${url})`, '<issue id="u" label="CRM-19" href="h" />']) {
    const block = `**Orden con otras tarjetas**\n\n* ${key}**.** Sale después de ${key}: no necesita su código.`;
    assert.deepEqual(markers(block, 'CRM-16').after, ['CRM-19'], key);
  }
});

test('a decision that states another card\'s order is never the card\'s own gate', () => {
  const decision = [
    'Texto de la tarjeta.', '', '+++ Notas del agente', '', '**Decisiones**', '',
    '* **d3.** Dividir CRM-16: esta mitad solo acepta los tipos de canal ocultos y sale antes de CRM-15; la mitad que exige un token firmado sale después de CRM-14 y CRM-19.',
    '', '+++',
  ].join('\n');
  assert.deepEqual(markers(decision, 'CRM-57').after, []);
});

test('a card never ships after itself', () => {
  const lines = ['**Orden con otras tarjetas**', '', '- **CRM-14.** Sale después de CRM-14: no necesita su código.', '- **CRM-19.** Sale después de CRM-19: no necesita su código.'].join('\n');
  assert.deepEqual(markers(lines, 'CRM-14').after, ['CRM-19']);
  assert.deepEqual(markers(lines).after, ['CRM-14', 'CRM-19']);
});

test('an order note may name only its pair and no order phrase; the gate line is allowed only where it may stand', () => {
  const note = 'CRM-57 no depende de CRM-14: lee solo la tabla vieja. La otra mitad (CRM-16) sale después de CRM-14 y CRM-19.';
  assert.deepEqual(orderNoteProblems(note, 'CRM-14', 'CRM-57'), [
    'names CRM-16, CRM-19, which is neither CRM-14 nor CRM-57',
    'uses an order phrase next reads ("sale después de CRM-14 y CRM-19")',
  ]);
  assert.deepEqual(orderNoteProblems('CRM-57 no depende de CRM-14: lee solo la tabla vieja en UTF-8.', 'CRM-14', 'CRM-57'), []);
  assert.deepEqual(orderNoteProblems('Si CRM-17 llega primero, declara las constantes; si no, usa las de CRM-57.', 'CRM-57', 'CRM-17'), []);
  const gate = 'Sale después de CRM-1: no necesita su código.';
  assert.equal(orderNoteProblems(gate, 'CRM-2', 'CRM-1').length, 1);
  assert.deepEqual(orderNoteProblems(gate, 'CRM-2', 'CRM-1', { gate: true }), []);
  assert.equal(orderNoteProblems('Sale después de CRM-3.', 'CRM-2', 'CRM-1', { gate: true }).length, 2);
});
