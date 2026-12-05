// Snapshots of a worktree's files as git commits, made through a private index so the real index, HEAD and every file stay
// as they are. Why not the real index: docs/plans/step-resume-private-index.md.
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const run = (root: string, env: NodeJS.ProcessEnv, args: string[]): SpawnSyncReturns<string> =>
  spawnSync('git', ['-C', root, ...args], { env, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
const ok = (root: string, env: NodeJS.ProcessEnv, args: string[]) => run(root, env, args).status === 0;
const gitPath = (root: string, env: NodeJS.ProcessEnv, name: string): string => {
  const p = run(root, env, ['rev-parse', '--git-path', name]).stdout.trim();
  return p ? (path.isAbsolute(p) ? p : path.join(root, p)) : '';
};

/**
 * Commits the whole worktree (tracked and untracked, not ignored) with HEAD as parent; '' when git refuses.
 * The private index starts as a copy of the real one (it carries stat data, so `add -A` rehashes little).
 */
export function snapshotFiles(root: string, env: NodeJS.ProcessEnv, message: string): string {
  let index = '';
  try {
    index = gitPath(root, env, 'sdlc-snapshot-index');
    if (!index) return '';
    const real = gitPath(root, env, 'index');
    fs.rmSync(index, { force: true });
    const e = { ...env, GIT_INDEX_FILE: index };
    if (real && fs.existsSync(real)) fs.copyFileSync(real, index);
    else if (!ok(root, e, ['read-tree', 'HEAD'])) return '';
    if (!ok(root, e, ['add', '-A'])) return '';
    const tree = run(root, e, ['write-tree']).stdout.trim();
    if (!tree) return '';
    const c = run(root, e, ['-c', 'user.name=sdlc', '-c', 'user.email=sdlc@localhost', 'commit-tree', tree, '-p', 'HEAD', '-m', message]);
    return c.status === 0 ? c.stdout.trim() : '';
  } catch { return ''; } finally { if (index) try { fs.rmSync(index, { force: true }); } catch { /* nothing to remove */ } }
}

/** Keeps <sha> under <ref> so git gc never prunes it. */
export const keepRef = (root: string, env: NodeJS.ProcessEnv, ref: string, sha: string): boolean => {
  try { return ok(root, env, ['update-ref', ref, sha, '']); } catch { return false; }
};

/** Puts the worktree's files back to commit <sha>, without touching HEAD, the real index or ignored files. */
export function restoreFiles(root: string, env: NodeJS.ProcessEnv, sha: string): boolean {
  let index = '';
  try {
    index = gitPath(root, env, 'sdlc-restore-index');
    if (!index) return false;
    fs.rmSync(index, { force: true });
    const e = { ...env, GIT_INDEX_FILE: index };
    if (!ok(root, e, ['read-tree', sha])) return false;
    const listed = run(root, env, ['ls-files', '-co', '--exclude-standard', '-z']);
    if (listed.status !== 0) return false;
    const inSnapshot = new Set(run(root, env, ['ls-tree', '-r', '--name-only', '-z', sha]).stdout.split('\0').filter(Boolean));
    for (const rel of listed.stdout.split('\0').filter(Boolean)) {
      if (!inSnapshot.has(rel)) fs.rmSync(path.join(root, rel), { force: true });
    }
    return ok(root, e, ['checkout-index', '-a', '-f']);
  } catch { return false; } finally { if (index) try { fs.rmSync(index, { force: true }); } catch { /* nothing to remove */ } }
}
