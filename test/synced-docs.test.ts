// What a Sync PR wrote while a run was going is committed before Resolve conflicts looks for a clean checkout.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, test } from 'vitest';
import { Git } from '../src/pipeline/git.js';
import { commitSyncedDocs } from '../src/pipeline/pr-link.js';
import { tmp } from './helpers.js';

const sh = (cwd: string, ...a: string[]) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8' }).trim();

function run() {
  const base = tmp();
  const origin = path.join(base, 'origin.git');
  const root = path.join(base, 'work');
  execFileSync('git', ['init', '-q', '--bare', origin]);
  execFileSync('git', ['init', '-q', '-b', 'sdlc/s', root]);
  sh(root, 'config', 'user.email', 't@example.com');
  sh(root, 'config', 'user.name', 't');
  fs.mkdirSync(path.join(root, 'items/s'), { recursive: true });
  fs.writeFileSync(path.join(root, 'items/s/ci-failure.md'), 'old\n');
  sh(root, 'add', '.');
  sh(root, 'commit', '-q', '-m', 'start');
  sh(root, 'remote', 'add', 'origin', origin);
  sh(root, 'push', '-q', 'origin', 'sdlc/s');
  const out: string[] = [];
  const ctx = { root, docs: 'items/s', log: 'items/s/logs', slug: 's', branch: 'sdlc/s', out: (l: string) => { out.push(l); }, git: new Git(root, process.env) };
  return { root, origin, ctx };
}

describe('synced pull request files', () => {
  test('new comments and a removed CI failure are committed and pushed, leaving a clean checkout', () => {
    const { root, origin, ctx } = run();
    fs.writeFileSync(path.join(root, 'items/s/pr-comments.md'), 'a comment\n');
    fs.rmSync(path.join(root, 'items/s/ci-failure.md'));
    commitSyncedDocs(ctx);
    expect(sh(root, 'status', '--porcelain')).toBe('');
    expect(sh(origin, 'log', '-1', '--format=%s', 'sdlc/s')).toBe('chore(s): sync PR comments');
  });

  test('nothing synced makes no commit', () => {
    const { root, ctx } = run();
    commitSyncedDocs(ctx);
    expect(sh(root, 'log', '--format=%s')).toBe('start');
  });
});
