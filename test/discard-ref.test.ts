import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { expect, test, vi } from 'vitest';
import { discard, runContext } from '../src/runs/index.js';
import { tmp } from './helpers.js';

test('discard counts and keeps the branch tip when an older tag shares its name', async () => {
  const root = tmp('discard-ref-');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  git('commit', '--allow-empty', '-qm', 'base');
  const branch = 'sdlc/example';
  git('branch', branch);
  const base = git('rev-parse', 'HEAD');
  const ctx = runContext(root, { ...process.env, SDLC_WT_BASE: path.join(root, 'wts') });
  const wt = path.join(ctx.wtBase, 'example');
  git('worktree', 'add', '-q', wt, branch);
  git('tag', branch, base);
  git('-C', wt, 'commit', '--allow-empty', '-qm', 'work');
  // A final commit lands while discard is archiving the run, after its initial branch lookup.
  fs.mkdirSync(path.join(wt, ctx.backlogDir, 'example'), { recursive: true });
  const copy = fs.cpSync;
  let tip = '';
  const archive = vi.spyOn(fs, 'cpSync').mockImplementationOnce((source, dest, options) => {
    git('-C', wt, 'commit', '--allow-empty', '-qm', 'final work');
    tip = git('-C', wt, 'rev-parse', 'HEAD');
    copy(source, dest, options);
  });
  const result = await discard(ctx, 'example', { yes: true }).finally(() => archive.mockRestore());
  expect(tip).toMatch(/^[0-9a-f]{40,64}$/);
  expect(result.code, result.err.join('\n')).toBe(0);
  expect(result.out.join('\n')).toContain('1 commit(s) not in main');
  expect(git('for-each-ref', '--format=%(objectname)', 'refs/sdlc-discarded/example')).toBe(tip);
  expect(git('rev-parse', `refs/tags/${branch}`)).toBe(base);
  expect(fs.readFileSync(path.join(ctx.reg, 'example.discarded'), 'utf8').trim()).toBe(`git branch ${branch} ${tip}`);
});
