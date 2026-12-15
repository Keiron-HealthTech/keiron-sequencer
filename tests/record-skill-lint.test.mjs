import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { guardNetwork } from './helpers/no-network.mjs';

guardNetwork();

const skill = readFileSync(new URL('../skills/record/SKILL.md', import.meta.url), 'utf8');
const flat = skill.replace(/\s+/g, ' ');
const says = text => assert.ok(flat.includes(text), `SKILL.md does not say ${JSON.stringify(text)}`);

test('front matter names the skill record and the push-pr trigger', () => {
  const front = skill.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? '';
  assert.match(front, /^name: record$/m);
  assert.match(front, /push-pr/);
  assert.match(front, /sequencer record/);
});

test('the push is the yes for one card, and nothing else is written to Linear', () => {
  says("Invoking push-pr is the user's yes");
  says('It needs no harvest plan hash and no `writeStarted` entry.');
  says('Never post a comment, create a card, move a card or edit any other part of a description.');
  says('Chilean Spanish, with tuteo and no voseo');
});

test('the steps read first, dry-run, then write, and every exit code is listed', () => {
  says('node ${CLAUDE_PLUGIN_ROOT}/scripts/record.mjs <CARD> --repo <repo dir> --checkout <absolute path of the checkout>');
  says('node ${CLAUDE_PLUGIN_ROOT}/scripts/record.mjs <CARD> --repo <repo dir> --checkout <path> --input <input.json>');
  says('run the same command with `--write`');
  for (const code of ['| 0 |', '| 1 |', '| 2 |', '| 3 |', '| 4 |', '| 5 |', '| 6 |']) assert.ok(skill.includes(code), code);
  says('`impact: "gate"`');
  says('--from <sha>');
});

test('a gate is work outside the PR, never what the PR and GitHub already enforce', () => {
  says('is something outside the PR that people must do or decide before merging or deploying');
  says('**Never a gate:** a stacked base or retargeting it, reviews, CI, a rebase, or anything else the PR and GitHub already show and enforce.');
});

test('a gate on a card the card ships after is dropped, not kept word for word', () => {
  says('Drop a live gate that only waits on one of them (deploy it or merge it first), even when the spike wrote it: never keep it word for word.');
  says('The CLI refuses a gate whose `ref` is `linear:<one of them>`.');
});

test('an order found while building goes in orders, never in a gate', () => {
  says('A gate that only waits on another card merging is an order');
  says('"orders": [{ "after": "CRM-…", "kind": "deploy", "evidence": "…" }]');
});

test('a gate holds one ask and says its type', () => {
  says('A gate holds one ask.');
  says('Split a step that asks for two things into one gate each');
  says('`type: "env"`');
  says('`type: "infra"`');
  says('`type: "other"`');
  says('The CLI refuses a gate without a `type`');
});

test('a gate states a traced consequence, with its evidence, or it is not recorded', () => {
  says('A gate states what is known to happen, not what might.');
  says('Every gate carries `evidence`');
  says('Never record an unverified claim as a gate');
  says('nor as a `design` or `detail` question or a finding');
});
