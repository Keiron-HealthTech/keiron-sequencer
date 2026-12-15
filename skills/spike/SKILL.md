---
name: spike
description: >
  Run a thin spike pass over every open execution card of a Linear project, in
  dependency order, in throwaway trees the spike creates, with no commits. The
  main session does each card inline; the spike CLI keeps the books (order,
  trees, snapshots, fixups, token windows, caps, resume) and writes one record
  per card to ~/.keiron-sequencer/<slug>/.
  Trigger: "sequencer spike", "spike the project", "run the spike pass",
  "resume the spike", "spikear el proyecto".
license: Apache-2.0
metadata:
  author: keiron
---

# keiron-sequencer spike

The CLI is `node ${CLAUDE_PLUGIN_ROOT}/scripts/spike.mjs`. Every command prints one
JSON object on stdout; commands that open or close something put `mark` first,
so the transcript records which session ran them. The CLI never edits code.
The main session does the card work inline, in the trees the CLI creates: no
subagent per card, no headless runs.

## Safety rules

- **Never commit, push or open a PR**, in a spike tree or in any repo. Each tree
  is a detached checkout with a push guard (a pre-push hook and an invalid push
  URL); never work around it. The CLI refuses a tree with a commit in it
  (Exit 6).
- Never commit the records either: they land in `~/.keiron-sequencer/<slug>/`, and
  they stay personal: never committed or shared. Linear is the only shared
  surface.
- Linear only through the CLI. Never read, print, cat or copy the Linear key:
  the CLI finds it, uses it for read-only queries and redacts it from every
  output. If it finds none (Exit 3), tell the user; never ask them to paste a
  key into the chat.
- No production DB writes. No patient data in logs, not even masked.
- Run heavy commands (install, build, type-check, tests) one at a time, with
  the target repo's own limits, through
  `node ${CLAUDE_PLUGIN_ROOT}/scripts/spike.mjs check [--track <id>] [--cwd <repoDir>] [--timeout-ms <n>] [--project <project ref>] -- <argv>...`:
  it runs the argv in the track's first open tree (`--cwd` picks a repo), takes a
  check slot first, and exits with the command's exit code, or 124 when the command
  ran past `--timeout-ms` (600000 by default) and was stopped. `next`, `tree`, `end` and `check` can
  answer `action: 'busy'` with exit code 75: no slot freed in time (`holders` names
  each slot's pid and command) or the run lock stayed held (`lock` names its pid);
  nothing was changed, so run the same command again. Never remove a lock or slot
  file by hand: its holder is alive.
- Patches and run state live in `~/.keiron-sequencer`, outside every repo: the run's
  folder is `~/.keiron-sequencer/<slug>/runs/<runId>/` (`patches/`, `trees/`, `notes/`,
  `logs/`, `run.json`). Never copy a patch into a repo. The per-card records
  go to `~/.keiron-sequencer/<slug>/`, next to the runs, and they hold no code.

## Preflight (before the first live run)

1. Draft `~/.keiron-sequencer/config.json` yourself; the user never writes it by
   hand and does not need to know its shape. Before the first live run of a
   project, run:

   ```bash
   node ${CLAUDE_PLUGIN_ROOT}/scripts/spike.mjs config <project ref> --out <draft.json> [--edit] [--root <dir>]...
   node ${CLAUDE_PLUGIN_ROOT}/scripts/spike.mjs config --draft <draft.json>
   node ${CLAUDE_PLUGIN_ROOT}/scripts/spike.mjs config --draft <draft.json> --approve <hash>
   ```

   - **Where the checkouts are.** Pass `--root` with the folder that holds the
     checkout this session runs in (for a worktree, the folder that holds the
     repo's main checkout). Only when the draft still reports a
     repo not found, or exits 2 with `no checkout roots` outside any checkout,
     ask once which folders hold their checkouts and draft again with each as
     `--root <dir>`.
   - **What the draft fills.** Each card's repo comes from its title prefix or
     its `Repo:` line. For each repo the draft reads the GitHub name and remote
     from the checkout's git remote, the default branch from the remote's HEAD,
     the setup command from the lockfile and standard risk paths from
     `docs/spike-config.example.json`. The typecheck needs no config.
   - **What the user sees.** One line per repo: `<repo> → <checkout path>`, plus
     each repo not found and each value the draft could not fill, in plain
     words, then one question: use these? Never show the JSON, the hash, the
     setup or the risk paths unless the user asks, and then the review
     (`config --draft <draft.json>`) shows them.
   - **Write** only on the user's yes, with `--approve <hash>`. A change the user
     asks for (another path, a repo to leave out) goes into a new draft; follow
     /keiron-sequencer:respike's config step (Missing config: draft, review,
     write) for every other case. `message: 'nothing to draft'` means the config
     already covers the project: say nothing and go on.
   - **Changing an existing entry** (a `setup` missing a step, a wrong
     checkout or branch): draft with `--edit`, which writes the whole config
     even when nothing is missing, make the change in that draft, review it
     and write it on the user's yes with the new hash. Never edit
     config.json by hand.
   - An empty `projects.<slug>.repos: []` is an error: leave the key out to
     allow every repo.
2. Edit access to `~/.keiron-sequencer` before the first live run. Without it,
   every edit in a spike tree asks for permission.
   - **Already there** (one of the session's working directories): say
     nothing and go on.
   - **Offer to make it permanent** first: ask the user once whether to add
     the folder's absolute path to `permissions.additionalDirectories` in
     their user settings (`~/.claude/settings.json`), which grants it to every
     session. On their yes, back the file up, add the path keeping every other
     key and entry, and go on once the folder is one of the session's working
     directories (Claude Code picks the change up live). Never edit their
     settings without that yes.
   - **Request it for this session** when they decline or it has not shown up:
     with a host tool that grants a folder to the session (the Claude desktop
     app has one), pass the absolute path of `~/.keiron-sequencer` and go on
     once it is granted. Never send the user to type a command the tool
     already does.
   - **Ask** only with no such tool (the terminal CLI): ask the user to add it
     as an additional directory (`/add-dir ~/.keiron-sequencer`).
   - Stop until the session can edit `~/.keiron-sequencer`.
3. Push guard on real checkouts: a worktree's guard is per-worktree config,
   which needs `extensions.worktreeConfig` set in the checkout. The CLI sets it
   only where it is absent and leaves it set afterwards. `tree`, the completion
   and `abandon` list those checkouts in `touchedCheckouts`. Report every
   checkout listed there to the user.

Install: the user installs it as a plugin; do not run these yourself:
`claude plugin marketplace add <owner>/keiron-sequencer`, then
`claude plugin install keiron-sequencer@keiron-sequencer`.

## Step 1: Begin or resume

`node ${CLAUDE_PLUGIN_ROOT}/scripts/spike.mjs begin <project ref> [--max-tokens <n>] [--max-cards <n>] [--box <n>] [--workers <n>] [--checks <n>] [--session-file <transcript.jsonl>]`

The ref is the project URL, slug, UUID or identifier. `begin` reads Linear
once, orders the open execution cards (blockers first, then milestone, then
card number), marks cards with an open PR tagged with their id as existing-PR
cards, and prints `{mark, runId, resumed, project, plan}`.

- Both caps are optional: use either, both or none. `--max-tokens` caps the
  weighted tokens of the cards finished in this invocation; `--max-cards` caps
  their count. Weighted tokens are input + 1.25 × cache creation + 0.1 × cache
  read + 5 × output. Caps are checked only between cards, never mid-card: a
  card that started always finishes, so a run may end over the token cap by
  the last card's cost. Every `begin` gives a fresh budget.
- `--box <n>` is a per-card budget in weighted tokens. It is warn-only: a card
  over its box keeps going, `end` warns, and the record carries
  `timeBox.over: true`. The box is fixed at the card's first window and never
  changes afterwards; a resume with another `--box` applies it only to cards
  that start later. Existing-PR cards never get a box. Never mark the scope
  incomplete for a box overrun: `scope.complete: false` is for scope that was
  genuinely left out, with a note.
- `--workers <n>` (default 1) is how many tracks run at once; above 1 the order is split into its
  connected tracks. `--checks <n>` (default 1) is how many typechecks, test runs and setup commands may run
  at once. Both are stored on the run, `status` and `tracks` print them, and a resume keeps them unless the
  flag is passed again (a resumed run keeps its tracks).
- `--session-file` names this session's transcript when the CLI cannot find
  it by its mark.
- A project with a paused or interrupted run resumes it: same `runId`, done
  cards untouched, the card in progress reopened. `action: 'nothing-to-do'`
  means the project's newest run is complete: report it and stop. For that
  project the pass is complete, and a new pass is made with /keiron-sequencer:respike.
- **Exit 5**: a cycle among the run's cards. Report the members and stop;
  nothing was created.

## Step 2: The card loop

Run `next` and `end` with the shell tool's longest timeout (600000 ms) or in
the background: both type-check (a replay at `next`, the card's trees at
`end`), and a check can take minutes. A command the shell kills mid-check
reports nothing; run it again.

1. `node ${CLAUDE_PLUGIN_ROOT}/scripts/spike.mjs next [--project <project ref>]`
   prints one of:
   - `action: 'card'`: the brief (`card`, `title`, `url`, `description`,
     `origin`, `pr`, `offProject`, `previous`, the open `trees`).
     `resumed: true` means work from an earlier execution is already in the
     trees: continue it. `previous` is the card's record from an earlier
     run (`spikedAt`, `findings`, `decisions`, `openDecisions`) on a respike,
     and `null` on a first spike. `packAnswers` (when present) lists the
     people's answers in the card's decision pack: see the notes rules.
     `unordered` (when present) lists the cards whose work is already in the
     trees though no blocks chain orders them before this card: the spike
     order put them there by milestone and number. See the notes rules.
   - `action: 'pause'` with `reason`, `spent` and `cap`: a cap was reached.
     Report the reason and the spend, and stop. The trees are kept.
   - `action: 'complete'`: see Step 3.
   - **Exit 7**, `action: 'unmeasured'`: a token cap is set and no transcript
     holds the last mark, so the spend cannot be checked. Run `next` again once
     this output is in the transcript, or resume with `begin` without
     `--max-tokens`. A box alone never blocks.
   - **Exit 1** "the run is paused (…): run begin to resume it".
2. **Premise check, before building.** List the card's checkable claims (a
   route is unused, a caller is the only one, something is already removed,
   a parameter is missing, the repo it names) and verify each one in the
   code before writing any.
   - Claims about production behaviour (traffic on a route the card removes
     or replaces, which callers or tokens hit a route before it is
     enforced, the error or usage baseline the card relies on) are checked
     in New Relic only when a New Relic CLI or tool is available on this
     machine. A claim it cannot settle, or that no tool can check, stays an
     open decision marked unverified.
   - Relevance: trace why the card exists (the decision or finding it came
     from) and whether that reason still holds in the cards that depend on
     its outcome, in their current text and code. When nothing depends on it
     any more, report the card as possibly obsolete, as a finding. Report
     only: never move or cancel the Linear card.
   - On a respike, give each finding in `previous.findings` an outcome in
     `priorFindings`: `holds`, `resolved` or `wrong`, with its text and ref,
     instead of rewriting it. A finding the card still needs restated goes
     in `findings` only when it is new.
3. Work the card inline. Open a repo's tree the first time the card needs it:
   `node ${CLAUDE_PLUGIN_ROOT}/scripts/spike.mjs tree <repoDir> [--project <project ref>]`
   prints its `path`; edit only under that path. The repo's setup commands run
   there once, sequentially. `action: 'setup-failed'` (Exit 1) names the
   command, its exit code and the log: fix the cause or report it; the next
   `tree` call retries the setup. A cause in the configured `setup` itself
   is changed with a `config --edit` draft (Preflight, item 1), never by
   hand; then call `tree` again. A tree whose setup already passed never
   runs it again: on the user's yes, run the added step once in its `path`.
   - For an existing-PR card (`origin: 'existing-pr'`) the CLI applies the PR's
     diff into that repo's tree once: at `tree <repoDir>` while the card is
     current, or at `next` when that tree is already open. Check `prDiff`:
     `applied`, or `conflict` with `prDiffError`, in which case the tree is
     left as it was; resolve it by hand or record the conflict as a finding.
   - When the card changes a class's constructor or providers, list the
     integration specs that build that class and run them before `end`.
   - Lint through the repo's own target (for example `nx lint <project>`),
     never eslint directly: the tree's setup already installed what the
     target needs.
4. Touching code an earlier card wrote: run
   `node ${CLAUDE_PLUGIN_ROOT}/scripts/spike.mjs candidates [--repo <repoDir>] [--project <project ref>]`.
   `action: 'candidates'` lists `{card, repo, path, ranges}` suggestions and
   records nothing. Confirm which earlier card the change fixes, then run
   `node ${CLAUDE_PLUGIN_ROOT}/scripts/spike.mjs fixup --fixes <CARD>[,<CARD>] --slug <kebab-slug> --note "<English>" --repo <repoDir> [--allow <kind>:<path>]... [--project <project ref>] -- <path>...`.
   It snapshots only those paths as a fixup patch, updates the fixed cards'
   records, and leaves every other change for the current card's patch.
   Record a fixup before the current card touches the same file: a fixup
   snapshots whole files, so a file the current card already changed would
   carry the current card's work into the fixup.
5. Write the card notes to `~/.keiron-sequencer/<slug>/runs/<runId>/notes/<CARD>.json`,
   or anywhere and pass `--notes <notes.json>` to `end`. Start from
   `notes-template`:
   `node ${CLAUDE_PLUGIN_ROOT}/scripts/spike.mjs notes-template <CARD> [--project <project ref>]`
   prints `notes`, a skeleton with every key and one placeholder item each
   (a string starting with `<` is a placeholder; `priorFindings` lists the
   old findings on a respike), and `allowed`, the values `source`, `kind`,
   `impact`, `status`, `owner` and `outcome` take. `end` refuses notes that
   do not fit, naming each `notes.*` path.
   - About 4 English given/when/then cases at card end (3 to 6; zero is
     refused). Cases cover what this card's own change does. A behavior an
     earlier card's work gives the tree (a check it adds, a field it
     carries) is that card's case, not this one's, even when this card
     relies on it.
   - **An unordered card you use is a dependency.** When this card uses code
     a card in `unordered` added (calls it, reads its option, relies on its
     check), record a `reorder` finding naming that card: the `text` says
     what this card uses, the `ref` is `linear:<CARD>`. Nothing else tells
     Linear: a fixup fires only when a card edits an earlier card's lines,
     and harvest proposes the blocks edge from this finding. A card in
     `unordered` you only sit next to (the same file, no use) is no finding.
   - Run the implication check on every open guess before recording it: read
     what the code already forces. `resolved`: it moves to `decisions`, with
     the evidence. `narrowed`: it stays in `openDecisions` with
     `status: narrowed` and the options the code rules out in `eliminated`
     (`option`, `why`). `open`: it stays as it is. Then tag it with `impact`
     (`design`, `detail` or `gate`) and `owner` (`people` or `code`); only
     `design` makes the verdict SDD. Tag it `gate` when it is a rollout
     precondition rather than a question about what to build: finding the
     owner of a caller, granting a permission, waiting for log-mode data
     before enforcing. Tag it `gate` only once traced: read what it
     depends on (the consuming code, the flag with the `flag-state` skill,
     the infrastructure) and write what you read in `evidence`. A claim the spike
     cannot trace stays a `detail` question saying what is unknown, never a
     gate. A gate holds one ask, so split a step that asks for two things,
     and give each its `type`: `env` for a variable or secret to set in the
     environments of the card's own repo, `infra` for infrastructure created
     outside the PR (a CDK stack, or an AWS resource made directly), `other` for
     anything else. A gate blocks merging or deploying the card, never
     building it, so it counts toward no verdict, route or pack question;
     /keiron-sequencer:next and /keiron-sequencer:start show it as a
     condition to clear before merge or deploy. Never write a gate that only
     waits on a card this card ships after ("Sale después de"): that is
     already a card gate, and `end` refuses it.
   - Before recording a `reorder` finding, compare the two cards' milestones:
     milestones are delivered in order, so a reorder that would make a card
     wait on one in a later milestone is recorded as a milestone question
     (which card moves), not as a plain order.
   - Never auto-resolve a decision about policy, security posture, legal or
     retention, UX copy, or rollout timing: it stays open with
     `owner: people`, whatever the code suggests.
   - **Pack answers are settled.** `packAnswers` in the brief lists the people's
     answers to the card's decision pack (`id`, `question`, `outcome`). Each is
     binding: record it as a decision stated as the outcome, not a mechanism,
     with `ref` `pack:<CARD>#<id>`, and never reopen it at spike depth. In the
     notes, `packAnswers` gives each one `now`: the `d<n>` that records it.
     When the code contradicts an answer, write a finding with `contradicts:
     pack:<CARD>#<id>` and the evidence; `end` then refuses the notes until you
     ask the user and record their call: keep the answer (`kept: <their
     call>`) or reopen it as an open decision (`now: o<n>`, `reopened: <their
     call>`). `end` refuses notes that leave an answered question without an
     entry. A card with no pack, or nothing answered, has no `packAnswers`.
   - `piiInLogs` attests each `<repoDir>/<path>` whose code logs patient data;
     the CLI never infers it. Both `openDecisions` and `piiInLogs` are
     required: use `[]` when there are none.
   - No diff text in the notes: the patch holds the change.
6. `node ${CLAUDE_PLUGIN_ROOT}/scripts/spike.mjs end <CARD> [--notes <notes.json>] [--allow <kind>:<path>]... [--skip-typecheck <reason>] [--project <project ref>]`
   type-checks each open tree, snapshots it, scans the patches for secrets,
   and writes the patches and the record. The typecheck needs no config: in
   a tree with a `tsconfig.json` and its own `tsc`, it type-checks the whole
   program through the repo's own TypeScript config, with the files the card
   changed added (specs the config excludes included), and only an error in
   a file the card changed refuses; errors elsewhere were there before.
   A repo's `spikeTypecheck` in `~/.keiron-sequencer/config.json` overrides it: an
   argv where `"{changed}"` expands to the changed files, or `false` to
   turn it off. It prints `record`, `patches`, `noChange` (repos
   with no change), `usage` and any `warnings` (case count, box overrun).
   - **Exit 8**, `action: 'typecheck'`: the typecheck failed in `repo`;
     nothing was written. The output names the `log` and holds its `tail`
     (`timedOut` when it hit its time limit). Fix the card's code and run
     `end` again. Run `end` with `--skip-typecheck "<reason>"` only when the
     failure is not this card's (the base already fails the same check); the
     reason is kept in the run.
   - **Exit 4**, `action: 'secret'`: a patch holds secret-like content. The
     output names the patch, path, line and kind, never the value. Remove it
     from the tree; for a false positive, run `end` again with
     `--allow <kind>:<path>`.
   - **Exit 6**: a tree guard failed (a commit in the tree, a moved HEAD, or a
     missing last tree). Report it. For a missing last tree, run
     `node ${CLAUDE_PLUGIN_ROOT}/scripts/spike.mjs rebuild <repoDir> [--project <project ref>]`.
7. Back to `next`.

While working a card: Proceed on trivial decisions, as a spike does, and record
them. Ask the user mid-card only on real conflicts.

### Several tracks

A spike run begun with `--workers` above 1 is split into its connected
tracks; check with `tracks`. Only when `tracks` lists more than one track is
the run driven exactly like a respike run's tracks: the coordinator loop of
/keiron-sequencer:respike Step 6: The card loop, with
`${CLAUDE_PLUGIN_ROOT}/skills/respike/worker.md` as the worker brief (one
worker subagent per track, crossings, then the combined check), and the run
ends with `combine`, never at `next`. A run with one track keeps the inline
card loop above and completes at `next`, whatever `--workers` says: a
connected map gives one track, and `combine` refuses it. `--workers 1` (the
default) always gives one track.

## Step 3: Completion, pause and cleanup

- `action: 'complete'`: every card is done. The trees are deleted (`removed`),
  older runs are pruned (`pruned`; the newest two runs per project are kept),
  and `touchedCheckouts` and `warnings` are listed. Report them, then tell the
  user the records in `~/.keiron-sequencer/<slug>/` are ready for them to review.
- `node ${CLAUDE_PLUGIN_ROOT}/scripts/spike.mjs pause [--project <project ref>]`
  stops on purpose and keeps the trees; `begin` resumes later with a fresh
  budget.
- `node ${CLAUDE_PLUGIN_ROOT}/scripts/spike.mjs abandon [--discard] [--project <project ref>]`
  only when the user asks: it deletes the run's trees; `--discard` is needed
  when a tree holds work no `end` has snapshotted.
- `node ${CLAUDE_PLUGIN_ROOT}/scripts/spike.mjs status [--project <project ref>]` is
  read-only: the current card's spend against its box, the open trees and the
  unsettled usage windows.
- `node ${CLAUDE_PLUGIN_ROOT}/scripts/spike.mjs tracks [--project <project ref>]` is
  read-only: each track's status, current card and done/total. A run with more
  than one track needs `--track <id>` on next, tree, notes-template, candidates,
  fixup, end and rebuild.
- `node ${CLAUDE_PLUGIN_ROOT}/scripts/spike.mjs cross --track <id> --card <CARD> --needs <CARD> --kind depends|changes --note <text> [--project <project ref>]`
  records that a card of one track needs (`depends`) or must change (`changes`)
  a card of another, and merges the two tracks. While the other track has a
  card in progress it answers `action: 'deferred'` (exit 1): run it again once
  that card has ended. Exit 5 when the need closes a cycle.
- `node ${CLAUDE_PLUGIN_ROOT}/scripts/spike.mjs combine [--project <project ref>]` runs
  once `next` answers `track-done` with `combine: true`: a run that had more than one
  track completes only through it. It applies every track's patches in one tree per
  repo (`trees/combined/<repoDir>`) and type-checks it: `combined-ok` completes the
  run; `combined-failed` lists each error with the cards whose patches touched it.
  The third failed round pauses the run with `reason: 'combine'`.
- `node ${CLAUDE_PLUGIN_ROOT}/scripts/spike.mjs fixup --combined --fixes <CARD>[,<CARD>] --note <text> --repo <repoDir> [--allow <kind>:<path>]... [--project <project ref>] -- <path>...`
  records a fix made in the combined tree, credited to the clashing cards with
  `from: 'combine'`; the next `combine` applies it on top of every track.
- `node ${CLAUDE_PLUGIN_ROOT}/scripts/spike.mjs prune [<slug>] [--dry-run]` applies
  the retention by hand.
- `--project <project ref>` on next, tree, check, candidates, fixup, end, rebuild,
  cross, combine, pause, abandon, status and tracks is needed only when more than one project has an
  active run.

## Exit codes

- **Exit 0**: done; read `action`.
- **Exit 1**: an error; one line on stderr says what to do. Report it rather
  than retrying blindly.
- **Exit 2**: usage. Fix the command.
- **Exit 3**: no Linear key found.
- **Exit 4**: secret-like content in a patch; nothing was written.
- **Exit 5**: a cycle among the run's cards; nothing was created. From
  `config`: the draft or config.json changed since its hash was shown; review
  again.
- **Exit 6**: a tree guard failed; nothing was written.
- **Exit 7**: usage unmeasured while a token cap is set.
- **Exit 8**: the typecheck failed at `end`; nothing was written.
