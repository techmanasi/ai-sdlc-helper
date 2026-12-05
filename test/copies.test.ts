import { describe, expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { writeCheckpoint, writeStopped } from '../src/pipeline/checkpoints.js';
import { copiesOf, deleteCopies, slugsWithCopies } from '../src/pipeline/copies.js';
import { cleanMergedRunBrief } from '../src/runs/completed.js';
import { deleteCopiesCommand } from '../src/runs/copies.js';
import { Git } from '../src/pipeline/git.js';
import { tmp } from './helpers.js';

function repo() {
  const root = tmp('ai-sdlc-copies-');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 't');
  fs.writeFileSync(path.join(root, 'a.ts'), 'a\n');
  git('add', '.');
  git('commit', '-qm', 'one');
  fs.mkdirSync(path.join(root, 'items/s/logs'), { recursive: true });
  const ctx: any = {
    root, log: 'items/s/logs', docs: 'items/s', env: process.env, slug: 's', git: new Git(root, process.env),
    config: { suites: [{ dir: '.' }], tests: {}, lint: null, integration: null, node: {} }, out: () => {},
  };
  const refs = (prefix: string) => git('for-each-ref', '--format=%(refname) %(objectname)', prefix).split('\n').filter(Boolean);
  const keep = (ref: string) => git('update-ref', ref, 'HEAD');
  return { root, ctx, git, refs, keep };
}

describe('kept copies of a run\'s files', () => {
  test('each stage keeps every step copy', () => {
    const r = repo();
    const rows = [];
    for (let i = 0; i < 6; i++) {
      fs.writeFileSync(path.join(r.root, 'a.ts'), `edit ${i}\n`);
      rows.push(writeCheckpoint(r.ctx, { stage: 'implement', step: `gate-${i}` })!);
    }
    const plan = writeCheckpoint(r.ctx, { stage: 'plan', step: 'write' })!;
    const kept = r.refs('refs/sdlc-steps/s/implement/');
    expect(kept).toHaveLength(6);
    expect(kept.map(l => l.split(' ')[1])).toEqual(rows.map(row => row.files));
    expect(r.refs('refs/sdlc-steps/s/plan/').map(l => l.split(' ')[1])).toEqual([plan.files]);
  });

  test('a stop counts as one of the stage\'s copies and is the one kept last', () => {
    const r = repo();
    for (let i = 0; i < 3; i++) writeCheckpoint(r.ctx, { stage: 'review', step: `r${i}` });
    fs.writeFileSync(path.join(r.root, 'a.ts'), 'half done\n');
    const stop = writeStopped(r.ctx, { stage: 'review', step: 'r3' })!;
    const kept = r.refs('refs/sdlc-steps/s/review/');
    expect(kept).toHaveLength(4);
    expect(kept.at(-1)).toMatch(new RegExp(`/stopped-\\d+-[0-9a-f-]+ ${stop.files}$`));
  });

  test('observing a merged pull request keeps its copies', async () => {
    const r = repo();
    const ref = 'refs/sdlc-steps/s/plan/1-a';
    r.keep(ref);
    cleanMergedRunBrief({ ...r.ctx, reg: path.join(r.root, '.git/sdlc-runs') }, 's', null, 'https://github.com/example/project/pull/1');
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(copiesOf(r.root, process.env, 's')).toEqual([ref]);
  });

  test('deleteCopies takes every copy of one item and leaves an item whose name starts the same', () => {
    const r = repo();
    for (const ref of ['refs/sdlc-steps/s/plan/1-a', 'refs/sdlc-killed/s/implement-2-3', 'refs/sdlc-checkpoints/s', 'refs/sdlc-checkpoints/s-undone', 'refs/sdlc-checkpoint-history/s/old',
      'refs/sdlc-steps/s-two/plan/1-a', 'refs/sdlc-checkpoints/s-two']) r.keep(ref);
    expect(slugsWithCopies(r.root, process.env)).toEqual(['s', 's-two']);
    expect(deleteCopies(r.root, process.env, 's')).toHaveLength(5);
    expect(copiesOf(r.root, process.env, 's')).toEqual([]);
    expect(copiesOf(r.root, process.env, 's-two')).toEqual(['refs/sdlc-checkpoints/s-two', 'refs/sdlc-steps/s-two/plan/1-a']);
  });

  test('delete-copies shows what goes without --yes (exit 6), deletes with it, and --all takes every item', () => {
    const r = repo();
    for (const ref of ['refs/sdlc-steps/s/plan/1-a', 'refs/sdlc-steps/s/plan/2-b', 'refs/sdlc-steps/t/plan/1-a']) r.keep(ref);
    const ctx: any = { root: r.root, reg: path.join(r.root, '.git/sdlc-runs'), env: process.env };
    let o = deleteCopiesCommand(ctx, 's', {});
    expect(o.code).toBe(6);
    expect(o.out).toContain('s: 2 kept copies of its files');
    expect(copiesOf(r.root, process.env, 's')).toHaveLength(2);
    o = deleteCopiesCommand(ctx, 's', { yes: true });
    expect(o).toMatchObject({ code: 0, out: ["s: 2 kept copies of its files", "Deleted 2 kept copies of s's files."] });
    expect(deleteCopiesCommand(ctx, 's', { yes: true }).code).toBe(1);
    o = deleteCopiesCommand(ctx, undefined, { all: true, yes: true });
    expect(o.code).toBe(0);
    expect(slugsWithCopies(r.root, process.env)).toEqual([]);
  });
});
