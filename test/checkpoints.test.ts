import { describe, expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { closeStage, docsHash, openStage, readCheckpoints, restoreStep, resumePoint, writeCheckpoint, writeStopped } from '../src/pipeline/checkpoints.js';
import { keepRef, restoreFiles, snapshotFiles } from '../src/pipeline/snapshot.js';
import { Git } from '../src/pipeline/git.js';
import { tmp } from './helpers.js';

function repo(env: Record<string, string> = {}) {
  const root = tmp('ai-sdlc-checkpoints-');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 't');
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src/a.ts'), 'export const a = 1;\n');
  git('add', '.');
  git('commit', '-qm', 'one');
  fs.mkdirSync(path.join(root, 'items/s/logs'), { recursive: true });
  const out: string[] = [];
  const ctx: any = {
    root, log: 'items/s/logs', docs: 'items/s', env, git: new Git(root, process.env),
    config: { suites: [{ dir: '.' }], tests: {}, lint: null, integration: null, node: {} },
    out: (l: string) => out.push(l),
  };
  const write = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  return { root, ctx, out, write };
}

describe('step checkpoints', () => {
  test('the docs hash follows the docs and leaves out the logs and the costs', () => {
    const r = repo();
    r.write('items/s/specs-1.md', 'spec');
    const first = docsHash(r.ctx);
    r.write('items/s/logs/impl-1.json', '{}');
    r.write('items/s/cost/impl-1.json', '{"usd":1}');
    expect(docsHash(r.ctx)).toBe(first);
    r.write('items/s/specs-1.md', 'spec, edited');
    expect(docsHash(r.ctx)).not.toBe(first);
    r.write('items/s/specs-1.md', 'spec');
    r.write('items/s/plan-1.md', 'plan');
    expect(docsHash(r.ctx)).not.toBe(first);
  });

  test('a resume goes on after the last finished step while nothing changed', () => {
    const r = repo();
    expect(openStage(r.ctx, 'implement')).toBe(true);
    writeCheckpoint(r.ctx, { stage: 'implement', step: 'baseline' });
    r.write('src/a.ts', 'export const a = 2;\n');
    writeCheckpoint(r.ctx, { stage: 'implement', step: 'agent', attempt: 1, data: { session: 'abc' } });
    writeCheckpoint(r.ctx, { stage: 'implement', step: 'gate', attempt: 1, data: { record: 'r1' } });
    const point = resumePoint(r.ctx, 'implement')!;
    expect(point.match).toBe(true);
    expect(point.changed).toEqual([]);
    expect(point.steps.map(s => s.step)).toEqual(['baseline', 'agent', 'gate']);
    expect(point.last).toMatchObject({ step: 'gate', attempt: 1, data: { record: 'r1' } });
    expect(point.steps[1].data).toEqual({ session: 'abc' });
  });

  test('an edit to the code or the docs since the last step is named, and the point does not match', () => {
    const r = repo();
    openStage(r.ctx, 'implement');
    writeCheckpoint(r.ctx, { stage: 'implement', step: 'gate', attempt: 1 });
    r.write('src/b.ts', 'export const b = 1;\n');
    expect(resumePoint(r.ctx, 'implement')).toMatchObject({ match: false, changed: ['code'] });
    fs.rmSync(path.join(r.root, 'src/b.ts'));
    expect(resumePoint(r.ctx, 'implement')!.match).toBe(true);
    r.write('items/s/plan-1.md', 'edited by hand');
    expect(resumePoint(r.ctx, 'implement')).toMatchObject({ match: false, changed: ['docs'] });
  });

  test('a passed stage, another stage started since, or SDLC_RESTART_STAGE=1 leaves nothing to go on from', () => {
    const r = repo();
    expect(resumePoint(r.ctx, 'spec')).toBeNull();
    openStage(r.ctx, 'spec');
    expect(resumePoint(r.ctx, 'spec')).toBeNull(); // no step finished yet
    writeCheckpoint(r.ctx, { stage: 'spec', step: 'agent' });
    expect(resumePoint(r.ctx, 'spec')).not.toBeNull();
    expect(resumePoint({ ...r.ctx, env: { SDLC_RESTART_STAGE: '1' } }, 'spec')).toBeNull();
    closeStage(r.ctx, 'spec');
    expect(resumePoint(r.ctx, 'spec')).toBeNull();

    openStage(r.ctx, 'implement');
    writeCheckpoint(r.ctx, { stage: 'implement', step: 'agent', attempt: 1 });
    openStage(r.ctx, 'review');
    expect(resumePoint(r.ctx, 'implement')).toBeNull();
  });

  test('a fresh start of the stage drops the steps of its earlier round', () => {
    const r = repo();
    openStage(r.ctx, 'implement');
    writeCheckpoint(r.ctx, { stage: 'implement', step: 'gate', attempt: 3 });
    openStage(r.ctx, 'implement');
    writeCheckpoint(r.ctx, { stage: 'implement', step: 'baseline' });
    expect(resumePoint(r.ctx, 'implement')!.steps.map(s => s.step)).toEqual(['baseline']);
  });

  test('a broken line is kept in errors.log and said, and the other rows still count', () => {
    const r = repo();
    openStage(r.ctx, 'plan');
    fs.appendFileSync(path.join(r.root, 'items/s/logs/checkpoints.jsonl'), '{not json\n');
    writeCheckpoint(r.ctx, { stage: 'plan', step: 'agent' });
    expect(readCheckpoints(r.ctx).map(row => row.kind)).toEqual(['open', 'step']);
    expect(r.out.join('\n')).toMatch(/WARNING: could not read a items\/s\/logs\/checkpoints\.jsonl line/);
    expect(fs.readFileSync(path.join(r.root, 'items/s/logs/errors.log'), 'utf8')).toContain('{not json');
  });
});

describe('step snapshots', () => {
  const sh = (root: string, ...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  const state = (root: string) => [sh(root, 'ls-files', '-s'), sh(root, 'rev-parse', 'HEAD'), sh(root, 'status', '--porcelain')];
  const setup = () => {
    const r = repo();
    r.ctx.slug = 's';
    r.write('.gitignore', 'ignored.txt\nnode_modules/\n');
    sh(r.root, 'add', '.'); sh(r.root, 'commit', '-qm', 'ignore');
    r.write('src/b.ts', 'b\n');
    r.write('ignored.txt', 'x');
    r.write('items/s/logs/.gitignore', '*\n');
    r.write('items/s/logs/run.log', 'log');
    return r;
  };

  test('a snapshot holds tracked and new files, not ignored ones, and leaves index, HEAD and status alone', () => {
    const r = setup();
    const before = state(r.root);
    const sha = snapshotFiles(r.root, process.env, 'snap');
    expect(sha).toMatch(/^[0-9a-f]{40}$/);
    expect(state(r.root)).toEqual(before);
    const names = sh(r.root, 'ls-tree', '-r', '--name-only', sha).split('\n');
    expect(names).toContain('src/a.ts');
    expect(names).toContain('src/b.ts');
    expect(names).not.toContain('ignored.txt');
    expect(names.filter(n => n.includes('logs/'))).toEqual([]);
    expect(fs.existsSync(path.join(r.root, '.git/sdlc-snapshot-index'))).toBe(false);
  });

  test('restore brings back edits and deletions, removes later files, keeps ignored files and the real index', () => {
    const r = setup();
    const sha = snapshotFiles(r.root, process.env, 'snap');
    r.write('src/a.ts', 'edited\n');
    fs.rmSync(path.join(r.root, 'src/b.ts'));
    r.write('src/late.ts', 'late\n');
    r.write('ignored.txt', 'changed');
    const index = sh(r.root, 'ls-files', '-s');
    expect(restoreFiles(r.root, process.env, sha)).toBe(true);
    expect(fs.readFileSync(path.join(r.root, 'src/a.ts'), 'utf8')).toBe('export const a = 1;\n');
    expect(fs.readFileSync(path.join(r.root, 'src/b.ts'), 'utf8')).toBe('b\n');
    expect(fs.existsSync(path.join(r.root, 'src/late.ts'))).toBe(false);
    expect(fs.readFileSync(path.join(r.root, 'ignored.txt'), 'utf8')).toBe('changed');
    expect(fs.readFileSync(path.join(r.root, 'items/s/logs/run.log'), 'utf8')).toBe('log');
    expect(sh(r.root, 'ls-files', '-s')).toBe(index);
  });

  test('a ref keeps a snapshot through gc', () => {
    const r = setup();
    const sha = snapshotFiles(r.root, process.env, 'snap');
    expect(keepRef(r.root, process.env, 'refs/sdlc-steps/s/1', sha)).toBe(true);
    expect(keepRef(r.root, process.env, 'refs/sdlc-steps/s/1', sh(r.root, 'rev-parse', 'HEAD').trim())).toBe(false);
    expect(sh(r.root, 'rev-parse', 'refs/sdlc-steps/s/1').trim()).toBe(sha);
    sh(r.root, 'reflog', 'expire', '--expire=now', '--all');
    sh(r.root, 'gc', '-q', '--prune=now');
    expect(sh(r.root, 'cat-file', '-t', sha).trim()).toBe('commit');
    expect(sh(r.root, 'show', `${sha}:src/b.ts`)).toBe('b\n');
  });

  test('writeCheckpoint records the files and keeps them under a ref', () => {
    const r = setup();
    const row = writeCheckpoint(r.ctx, { stage: 'Implement', step: 'gate' })!;
    expect(row.files).toMatch(/^[0-9a-f]{40}$/);
    expect(sh(r.root, 'for-each-ref', '--format=%(objectname)', 'refs/sdlc-steps/s/').trim()).toBe(row.files);
    expect(readCheckpoints(r.ctx)[0]).toMatchObject({ files: row.files });
  });

  test('resumePoint compares with a trailing stopped row', () => {
    const r = setup();
    openStage(r.ctx, 'Implement');
    writeCheckpoint(r.ctx, { stage: 'Implement', step: 'gate' });
    r.write('src/a.ts', 'half done\n');
    const stopped = writeStopped(r.ctx, { stage: 'Implement', step: 'agent', attempt: 2 })!;
    expect(stopped.files).toBeTruthy();
    const same = resumePoint(r.ctx, 'Implement')!;
    expect(same.match).toBe(true);
    expect(same.stopped).toMatchObject({ step: 'agent', attempt: 2 });
    r.write('src/a.ts', 'edited after the stop\n');
    const after = resumePoint(r.ctx, 'Implement')!;
    expect(after.match).toBe(false);
    expect(after.changed).toContain('code');
  });

  test('restoreStep keeps the current files under refs/sdlc-killed and restores the step', () => {
    const r = setup();
    openStage(r.ctx, 'Implement');
    const row = writeCheckpoint(r.ctx, { stage: 'Implement', step: 'gate' })!;
    r.write('src/a.ts', 'killed mid-edit\n');
    const res = restoreStep(r.ctx, row, 'implement');
    expect(res.restored).toBe(true);
    expect(res.killed).toMatch(/^refs\/sdlc-killed\/s\/implement-\d+-[0-9a-f-]+$/);
    expect(fs.readFileSync(path.join(r.root, 'src/a.ts'), 'utf8')).toBe('export const a = 1;\n');
    expect(sh(r.root, 'show', `${res.killed}:src/a.ts`)).toBe('killed mid-edit\n');
    expect(restoreStep(r.ctx, { ...row, files: undefined }, 'x')).toEqual({ restored: false });
    expect(fs.readFileSync(path.join(r.root, 'items/s/logs/errors.log'), 'utf8')).toContain('no files');
  });
});
