import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { discard, runContext } from '../src/runs/index.js';
import { tmp } from './helpers.js';

it('keeps both tips and leaves the branch in place when it advances during discard', async () => {
  const repo = fs.realpathSync(tmp());
  const env = {
    ...process.env, SDLC_WT_BASE: path.join(repo, 'wts'), AI_SDLC_HELPER_CONFIG_DIR: tmp(),
    GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 't@t',
  };
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'initial');
  const original = git('rev-parse', 'HEAD');
  const newer = git('commit-tree', 'HEAD^{tree}', '-p', original, '-m', 'concurrent work');
  const ctx = runContext(repo, env);
  const branch = 'refs/heads/sdlc/item';
  git('worktree', 'add', '-q', '-b', 'sdlc/item', path.join(ctx.wtBase, 'item'));
  const hooks = path.join(repo, '.git/hooks');
  git('config', 'core.hooksPath', hooks);
  fs.writeFileSync(path.join(hooks, 'reference-transaction'), `#!/bin/sh
if [ "$1" = committed ] && grep -q ' ${original} refs/sdlc-discarded/item/' ; then
  git update-ref ${branch} ${newer} ${original}
fi
`, { mode: 0o755 });

  const result = await discard(ctx, 'item', { yes: true });
  expect(result.err.join(' ')).toContain('moved during discard');
  expect(git('rev-parse', branch)).toBe(newer);
  expect(git('for-each-ref', '--format=%(objectname)', 'refs/sdlc-discarded/item').split('\n').sort()).toEqual([original, newer].sort());
});
