---
name: record
description: >
  Keep one card's spike record and its Linear agent notes in step with what its
  PR builds, right after the PR is pushed: the session states the cases,
  decisions, open decisions (gate for what people must do outside the PR
  before merging or deploying),
  findings and the Spanish notes; the record CLI takes the patch and size from
  the card's own commits, replaces the record (the old one goes to history) and
  replaces only the card's agent notes block. Comments and new cards come back
  as drafts. Trigger: "sequencer record", "record the card", "actualizar el
  record de la tarjeta", or the push-pr skill after it pushes a card's branch.
license: Apache-2.0
metadata:
  author: keiron-sequencer
---

# keiron-sequencer record

The CLI is `node ${CLAUDE_PLUGIN_ROOT}/scripts/record.mjs`. It works on one card.
With no `--input` it only reads. With `--input` and no `--write` it is a dry run.
`--write` writes the record and the card's agent notes block.

## When it runs, and what the yes covers

- push-pr runs this step after every push of a card's branch, including pushes
  to a PR that is already open. **Invoking push-pr is the user's yes** to
  `--write` for that card. Outside push-pr, run `--write` only when the user
  asks for it.
- The yes covers one card: its local record, its translations in
  `notes.es.json`, and the `+++ Notas del agente … +++` block of its
  description. It needs no harvest plan hash and no `writeStarted` entry.
- Never post a comment, create a card, move a card or edit any other part of
  a description. Scope-change comments and follow-up cards go in
  `drafts`. The CLI returns them, and you show them to the user, who sends them.
- Every text in Linear (the `es` of each item and every draft) is in Chilean
  Spanish, with tuteo and no voseo, in the register harvest uses. The record
  itself is in English.

## Step 1: Read

Run this in the card's checkout:

```bash
node ${CLAUDE_PLUGIN_ROOT}/scripts/record.mjs <CARD> --repo <repo dir> --checkout <absolute path of the checkout>
```

- `<repo dir>` is the repo's key in `~/.keiron-sequencer/config.json`, usually
  the repo's name.
- The project comes from the card. Pass `<slug>` before `<CARD>` only to pin it.
- `status: "skipped"` means the card has no Linear project or its project was
  never spiked. Say so in one line and stop.
- `status: "needs-input"` returns:
  - `commits`: the card's own commits. These are the commits at the tip whose
    subject carries `(CARD)` or `[CARD]`, so a stacked base's commits stay out
    even when the base was rewritten. Check that the list is the card's.
  - `diff`: the command that shows the card's diff.
  - `live`: the record as it stands now.
  - `packAnswers`: the answered questions of the card's decision pack.
  - `block`: the card's current agent notes block.
- Exit 4 when the commits cannot be picked: a card commit below another
  card's commit, or no card commit at the tip. Ask the user for the commit
  before the card's first one, then pass `--from <sha>`.

## Step 2: Gather what was built

Gather these, from what was actually built and not from the old spike:

- **The diff of the card's commits.** Run the command from `diff`.
- **The PR description,** `gh pr view --json body`. Take the section on deploys
  and external dependencies. A step there that people must do outside the PR
  before merging or deploying is a candidate gate; a merge order or a stacked
  base is not (see `openDecisions` below).
- **The evidence for each candidate gate,** new or kept from the live record,
  spike-made ones included. A gate states what is known to happen, not what
  might. Trace it in what it depends on, in this session:
  - a consequence in another repo (the frontend, a consumer): read the code
    that consumes it at the latest default branch (`origin/development` for
    crm-frontend) and write what happens, where, in which file;
  - a flag: run the `flag-state` skill and quote its result;
  - infrastructure, a variable or a permission: check that it is needed and
    not already in place.
  Hedged wording ("could", "might", "may break", "has to handle") with no
  traced outcome is not a gate. Never record an unverified claim as a gate,
  nor as a `design` or `detail` question or a finding: tell the user what you
  could not verify and ask. A question that names what is unknown, with no
  guessed outcome, may stay open.
- **The decisions in this conversation:** what was chosen and why, and what
  was dropped from the spike's plan.
- **The live record and the current block.** Keep each item that still holds,
  word for word, so its Spanish text is reused. Rewrite or drop each item
  the build changed. Drop a live gate that only waits on a card listed in
  `shipsAfter` (see `openDecisions` below).

## Step 3: Write the input

Write the input as JSON in the scratchpad, never in the repo:

```json
{
  "scope": { "complete": true, "note": null },
  "cases": [{ "given": "…", "when": "…", "then": "…", "es": "Dado …, cuando …, entonces …" }],
  "decisions": [{ "text": "… and why, with the evidence", "es": "…" }],
  "findings": [{ "kind": "risk", "text": "…" }],
  "priorFindings": [{ "text": "<a finding of the live record that no longer holds, word for word>", "outcome": "resolved" }],
  "openDecisions": [{ "text": "…", "impact": "gate", "type": "env", "owner": "people", "evidence": "…", "es": "…" }],
  "orders": [{ "after": "CRM-…", "kind": "deploy", "evidence": "…" }],
  "piiInLogs": [],
  "drafts": { "comments": [{ "card": "CRM-…", "text": "…" }], "newCards": [{ "title": "…", "description": "…" }] }
}
```

- **cases:** what the PR does, in given, when and then. `source` defaults to
  `patch`.
- **refs:** a `ref` left out, or written as `"patch"`, names the card's patch.
  Use `linear:<CARD>` for an item that comes from the card text.
- **decisions:** what the build settled and why, including what it dropped
  from the spike's plan.
- **Pack answers** are settled: the CLI adds each answered question as a
  decision with its `pack:<CARD>#q<n>` ref. Write one yourself only to word it
  differently. If the build contradicts an answer, ask the user. Never reopen
  one on your own.
- **openDecisions:** only what is still open.
  - **`impact: "gate"`** is something outside the PR that people must do or
    decide before merging or deploying: infrastructure to create, a variable
    to set, an approval, a rollout choice. It never blocks starting the card.
  - **A gate holds one ask.** Split a step that asks for two things into one
    gate each, even when the PR description writes them as one sentence.
    "Create the request-logs bucket in the infrastructure repo and set
    AWS_S3_REQUEST_LOGS_BUCKET in every environment; until then the middleware
    writes nothing" is two gates, and each keeps the consequence that applies
    to it.
  - **`type: "env"`** is a variable or secret to set in the environments of
    the card's own repo, and nothing else. A PR whose only open gates are
    `env` may go to review; it still does not merge until they are done.
  - **`type: "infra"`** is infrastructure created outside the PR, in each
    environment: a CDK stack in the infrastructure repo, or an AWS resource made
    directly (a bucket, a queue, a Lambda, an ECR repository, an IAM role, a
    Secrets Manager entry).
  - **`type: "other"`** is every other gate: a change in another repo that is
    not infrastructure, an approval, a rollout choice, an order between the
    card's own deploys (the migration before the code).
  - The CLI refuses a gate without a `type` (exit 4).
  - **Never a gate:** a stacked base or retargeting it, reviews, CI, a rebase,
    or anything else the PR and GitHub already show and enforce.
  - **A gate that only waits on another card merging is an order,** in
    `orders`, never in `openDecisions`.
  - **A card it ships after is already a gate.** `shipsAfter` lists the cards
    the description says the card ships after and the orders harvest decided
    for it (`orders` in the first run's output, which the CLI writes into the
    block); next, start and Shipyard show each as a card gate, which clears
    when that card's PR merges. Drop a live gate that only waits on one of them (deploy it or
    merge it first), even when the spike wrote it: never keep it word for
    word. The CLI refuses a gate whose `ref` is `linear:<one of them>`.
  - **Gates never loop.** The CLI reads every card's order lines and refuses
    (exit 4) when they and the gates being recorded make two cards each wait
    on the other, naming each wait. Fix the order line in Linear or drop the
    gate; never keep both.
  - Every gate carries `evidence`: the file read and what it does, or the
    command or query run and its result. The CLI refuses a gate without it
    (exit 4). The `text` and `es` state the traced outcome; file paths stay
    in `evidence`.
  - **`design` and `detail`** are for questions the build left open.
  - **Defaults:** `status` is `open`, `owner` is `people`, `eliminated` is `[]`
    and `ref` is `linear:<CARD>`.
- **orders:** an order with another card that the build found and the card
  does not say yet: `after` is the other card, `kind` is `deploy` (it merges
  and deploys after it) or `contract` (it calls a route, message or event that
  card adds), and `evidence` the file read or call that shows it. The CLI
  writes "Sale después de" or "Usa el contrato de" in the block's
  "Orden con otras tarjetas" and adds the edge to `harvest.json`. A card
  whose code this one needs is a stacked base, not an order: the CLI refuses
  a pair `harvest.json` has as a `code` edge (exit 4).
- **findings and priorFindings:**
  - A finding of the live record that still holds is repeated word for word in
    `findings`.
  - One that no longer holds goes in `priorFindings` with `resolved` or
    `wrong`. Leaving one out is refused.
  - Outcomes from a previous run of this step are kept.
- **es:** one line of Spanish per case, decision and open decision.
  - Leave it out where the item's text is unchanged; the CLI reuses the card's
    translation of the same text.
  - Write no history ("se movió a …"). The block says what the card builds now.
  - State no order in it: none of sale después de, usa el contrato de, depende
    de, espera a, necesita, bloquea, habilita or gates: followed by a card.
    Only the order section holds an order, so the CLI refuses such a line,
    given or reused, as a missing translation.
- **piiInLogs:** the paths that log patient data, when there are any.
- **drafts:** the comments and cards you would send, in Chilean Spanish, for
  the user to send.

## Step 4: Dry run, then write

```bash
node ${CLAUDE_PLUGIN_ROOT}/scripts/record.mjs <CARD> --repo <repo dir> --checkout <path> --input <input.json>
```

Read the output:

- `record.changed`: the fields that move.
- `record.unchanged: true` means nothing new was learned, so no record is
  written.
- `translations.missing`: give an `es` for each item listed. The exit code is 4
  until none are missing.
- `block.after`: the block the card would get.
- `warnings`: a derived `riskAreas` or `novelty` that moves, a pack stamped
  against an older record, an order note to reword, and a line under **Orden
  con otras tarjetas** the write would drop because it is not `- **KEY.** text`
  (a key Linear turned into a link still reads). Tell the user which line
  before `--write`.

When the dry run is clean, run the same command with `--write`.

| Exit | Meaning |
|---|---|
| 0 | Done: written, dry run, needs-input or skipped (see `status`) |
| 1 | Linear or an internal error |
| 2 | Usage |
| 3 | No Linear key (`LINEAR_API_KEY` or `~/.config/keiron-planner/linear.key`) |
| 4 | Invalid input, a gate on a card it ships after, gates that loop, a gate without its evidence or type, missing translations, or commits that cannot be picked. Nothing was written |
| 5 | Refused: the card is in another project, the description has two blocks or an unterminated one, or the card changed while recording. Nothing was written to Linear |
| 6 | Unverified: Linear did not show the block, or the rest of the description changed. The backup has the old block |

`--write` keeps a copy of the old block and of the card's old translations in
`~/.keiron-sequencer/<slug>/record/<CARD>/`. It logs the write in
`harvest/applied.jsonl`, so `harvest undo --run record-<CARD>@<time>` lists it.
The old record goes to `spike/history/<CARD>/`. Running again with the same
input writes nothing.

## Step 5: Report

In a few lines:

- the card and the commits used;
- what changed in the record (or that nothing did);
- whether the block was written and verified;
- the backup path;
- each candidate gate left out because it could not be verified, with what
  is missing, and the question for the user. Under push-pr, write the rest
  and leave that item out until the user answers.

Then show each draft as plain text, ready to paste, and say that nothing was
sent.
