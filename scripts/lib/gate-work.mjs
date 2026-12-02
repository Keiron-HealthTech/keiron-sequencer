import { basename } from 'node:path';
import { isMerged, isOpen } from './start/base.mjs';
import { carriesKey } from './start/checkout.mjs';

const settingsOf = (config, dir) => (dir ? config.repos?.[dir] ?? null : null);

function localCopy(work, mine) {
  const hit = (work?.local ?? []).find(l => mine(l.branch) || (l.kind === 'worktree' && mine(basename(l.path))));
  if (!hit) return null;
  return { repo: hit.repoDir ?? null, branch: hit.branch ?? null, path: hit.path, worktree: hit.kind === 'worktree' };
}

function localReads(local, base) {
  const head = local.branch ?? 'HEAD';
  return [
    `git -C ${local.path} diff ${base ? `${base}...` : ''}${head}`,
    ...(local.worktree ? [`git -C ${local.path} status --short`, `git -C ${local.path} diff HEAD`] : []),
  ];
}

// Where a gate card's work is, so the session that starts the gated card can read it: a merged or open PR (drafts included),
// else a pushed branch, else a local branch or worktree; with a local copy named too, since it may hold unpushed work.
// prs: the card's PRs; work: next's localWork shape ({ repos: dir -> { path, heads }, local }); not: the gated card, whose own
// branches never count. Null when nothing of it can be read.
export function gateWork(key, { prs = [], work, config, not = null }) {
  const mine = name => Boolean(name) && carriesKey(name, key) && !(not && carriesKey(name, not));
  const local = localCopy(work, mine);
  const baseOf = dir => {
    const s = settingsOf(config, dir);
    return s?.defaultBranch ? (s.remote ? `${s.remote}/${s.defaultBranch}` : s.defaultBranch) : null;
  };
  const withLocal = (found, reads) => {
    const copy = local && (!found.repo || !local.repo || local.repo === found.repo) ? local : null;
    return { ...found, ...(copy ? { local: copy } : {}), read: [...reads, ...(copy ? localReads(copy, baseOf(copy.repo)) : [])] };
  };
  const merged = prs.find(isMerged);
  const open = prs.filter(isOpen).sort((a, b) => Number(Boolean(a.isDraft)) - Number(Boolean(b.isDraft)));
  const pr = merged ?? open[0] ?? null;
  if (pr) {
    const found = {
      kind: 'pr', repo: pr.repoDir ?? null, github: pr.github, number: pr.number, url: pr.url, draft: Boolean(pr.isDraft),
      state: isMerged(pr) ? 'merged' : 'open', branch: pr.headRefName ?? null,
    };
    return withLocal(found, [`gh pr diff ${pr.number} --repo ${pr.github}`]);
  }
  for (const [dir, r] of work?.repos ?? []) {
    const branch = Object.keys(r.heads ?? {}).sort().find(mine);
    if (!branch) continue;
    const s = settingsOf(config, dir);
    const remote = s?.remote ?? 'origin';
    const path = r.path ?? s?.checkout ?? null;
    const base = s?.defaultBranch ? `${remote}/${s.defaultBranch}` : null;
    const reads = path ? [`git -C ${path} fetch ${remote} ${branch}`, `git -C ${path} diff ${base ? `${base}...` : ''}${remote}/${branch}`] : [];
    return withLocal({ kind: 'branch', repo: dir, branch, path }, reads);
  }
  if (local) return { kind: 'local', ...local, read: localReads(local, baseOf(local.repo)) };
  return null;
}

// What the session that starts a contract-gated card is told about the interface it uses.
export function contractUse(key, work, { written = false } = {}) {
  const where = !work ? null
    : work.kind === 'pr' ? `${work.state === 'merged' ? 'merged' : work.draft ? 'draft' : 'open'} PR ${work.github}#${work.number}`
    : work.kind === 'branch' ? `pushed branch ${work.branch}`
    : `local ${work.worktree ? 'worktree' : 'branch'} ${work.branch ?? ''} at ${work.path}`.replace('  ', ' ');
  if (where) {
    return `build against the interface ${key} adds in its ${where} (read its diff with the commands in read): the route, params, `
      + `message or event and the response as it defines them; do not invent any of it, and flag in the PR what ${key} has not settled yet`;
  }
  if (written) {
    return `${key} has no work to read yet: build against the contract written in this card ("Contrato"), and flag in the PR that `
      + `${key} must match it`;
  }
  return `${key} has no PR, branch or worktree yet, so its interface does not exist: do not invent it`;
}
