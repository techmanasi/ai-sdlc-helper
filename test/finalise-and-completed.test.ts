import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, test } from 'vitest';
import { Git } from '../src/pipeline/git.js';
import { snapshot } from '../src/changes/index.js';
import {
  finalise, getPrFromBrief, recordPrInBrief, clearPrInBrief,
} from '../src/pipeline/finalise.js';
import {
  archiveCompleted, archiveTask, unarchiveTask,
} from '../src/backlog/archive.js';
import { backlogItems } from '../src/backlog/index.js';
import {
  listCompletedTasks, getCompletedTaskDetail, isArchivedInIndex,
} from '../src/runs/completed.js';
import { runContext } from '../src/runs/index.js';
import { commitPrLink, linkPrInBrief } from '../src/pipeline/pr-link.js';
import { main } from '../src/cli/main.js';
import { tmp } from './helpers.js';

function gitCmd(cwd: string, ...args: string[]) {
  const r = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args], { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}

function makeRepo(dir: string, slug = 'task-one') {
  gitCmd(dir, 'init', '-q', '-b', 'main');
  gitCmd(dir, 'config', 'user.name', 'test');
  gitCmd(dir, 'config', 'user.email', 'test@example.com');
  fs.mkdirSync(path.join(dir, 'Docs/backlog', slug), { recursive: true });
  fs.writeFileSync(path.join(dir, 'Docs/backlog/index.md'), `# Backlog\n\n- [ ] \`${slug}\` - Feature: Test task\n`);
  fs.writeFileSync(path.join(dir, 'Docs/backlog', slug, 'brief.md'), `# ${slug}\n\nType: feature\nPriority: P1\n`);
  fs.writeFileSync(path.join(dir, 'README.md'), '# Test\n');
  gitCmd(dir, 'add', '-A');
  gitCmd(dir, 'commit', '-q', '-m', 'initial commit');
  return dir;
}

describe('Finalise stage & PR workflow', () => {
  test('getPrFromBrief and recordPrInBrief handle YAML frontmatter and body links', () => {
    const briefWithFm = `---
pr: https://github.com/org/repo/pull/42
---

# task-one
Type: feature
`;
    expect(getPrFromBrief(briefWithFm)).toBe('https://github.com/org/repo/pull/42');

    const briefWithoutFm = `# task-two\nType: bug\n`;
    expect(getPrFromBrief(briefWithoutFm)).toBeNull();

    const updated = recordPrInBrief(briefWithoutFm, 'https://github.com/org/repo/pull/100');
    expect(getPrFromBrief(updated)).toBe('https://github.com/org/repo/pull/100');
    expect(updated).toContain('pr: https://github.com/org/repo/pull/100');

    // Updating existing PR
    const updatedAgain = recordPrInBrief(updated, 'https://github.com/org/repo/pull/200');
    expect(getPrFromBrief(updatedAgain)).toBe('https://github.com/org/repo/pull/200');
  });

  test('clearPrInBrief undoes recordPrInBrief in each of its shapes', () => {
    const url = 'https://github.com/org/repo/pull/7';
    // No front matter: recordPrInBrief adds a block, clearing removes it again.
    const plain = '# task\nType: bug\n';
    expect(clearPrInBrief(recordPrInBrief(plain, url))).toBe(plain);
    // Front matter with other keys: only the pr line goes.
    const other = '---\nowner: me\npr: ' + url + '\n---\n\n# task\n';
    const cleared = clearPrInBrief(other);
    expect(cleared).toBe('---\nowner: me\n---\n\n# task\n');
    expect(getPrFromBrief(cleared)).toBeNull();
    // A body line.
    const body = '# task\nPR: ' + url + '\nType: bug\n';
    const noBody = clearPrInBrief(body);
    expect(getPrFromBrief(noBody)).toBeNull();
    expect(noBody).toBe('# task\nType: bug\n');
    // Nothing to clear.
    expect(clearPrInBrief(plain)).toBe(plain);
  });

  test('finalise commits changes, ticks backlog, and records PR when enabled', () => {
    const repo = makeRepo(tmp('finalise-test-'));
    const git = new Git(repo);
    const slug = 'task-one';
    const docs = `Docs/backlog/${slug}`;
    const log = `${docs}/logs`;
    fs.mkdirSync(path.join(repo, log), { recursive: true });
    const baseline = `${log}/baseline.json`;
    snapshot(path.join(repo, baseline), { root: repo });

    // Make code changes
    fs.writeFileSync(path.join(repo, 'new-feature.js'), 'export const hello = "world";\n');

    let out = '';
    let err = '';
    const res = finalise({
      git,
      slug,
      docs,
      baseline,
      backlog: 'Docs/backlog/index.md',
      createPr: false,
      out: l => { out += `${l}\n`; },
      err: l => { err += `${l}\n`; },
    });

    expect(res.committed).toBe(1);
    expect(err).toBe('');
    expect(out).toContain(`DONE: ${slug} on main. Committed 1 file(s)`);
    // Backlog item ticked
    const indexText = fs.readFileSync(path.join(repo, 'Docs/backlog/index.md'), 'utf8');
    expect(indexText).toContain(`- [x] \`${slug}\``);
    // Skips file generated
    expect(fs.existsSync(path.join(repo, log, 'finalise-skipped.md'))).toBe(true);
  });
});

describe('a failed gh pr create and the pull request link in the run\'s checkout', () => {
  test('Create PR off with the draft PR in brief.md: the backlog waits for the merge, and nothing says a PR was created', () => {
    const root = tmp('finalise-draft-');
    fs.mkdirSync(path.join(root, 'repo'));
    const repo = makeRepo(path.join(root, 'repo'), 'task-one');
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const savedPath = process.env.PATH;
    process.env.PATH = `${bin}:${savedPath}`;
    try {
      const docs = 'Docs/backlog/task-one';
      const log = `${docs}/logs`;
      const url = 'https://github.com/o/r/pull/146';
      fs.writeFileSync(path.join(repo, docs, 'brief.md'), recordPrInBrief(fs.readFileSync(path.join(repo, docs, 'brief.md'), 'utf8'), url));
      gitCmd(repo, 'commit', '-q', '-am', 'link draft');
      fs.mkdirSync(path.join(repo, log), { recursive: true });
      snapshot(path.join(repo, log, 'baseline.json'), { root: repo });
      fs.writeFileSync(path.join(repo, 'new-feature.js'), 'export const hello = 1;\n');
      let out = '';
      finalise({ git: new Git(repo), slug: 'task-one', docs, baseline: `${log}/baseline.json`, backlog: 'Docs/backlog/index.md', createPr: false, out: l => { out += `${l}\n`; }, err: () => {} });
      expect(out).not.toContain('PR created');
      expect(out).toContain(`Backlog item will be marked completed once ${url} is merged into main.`);
      expect(fs.readFileSync(path.join(repo, 'Docs/backlog/index.md'), 'utf8')).toContain('- [ ] `task-one`');
    } finally { process.env.PATH = savedPath; }
  });

  test('release regression: a requested PR keeps the backlog open when gh is unavailable', () => {
    const root = tmp('finalise-no-gh-');
    const repo = path.join(root, 'repo');
    fs.mkdirSync(repo);
    makeRepo(repo);
    gitCmd(root, 'init', '--bare', 'origin.git');
    gitCmd(repo, 'remote', 'add', 'origin', path.join(root, 'origin.git'));
    const docs = 'Docs/backlog/task-one';
    const baseline = `${docs}/logs/baseline.json`;
    fs.mkdirSync(path.dirname(path.join(repo, baseline)), { recursive: true });
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin);
    const git = process.env.PATH!.split(path.delimiter).map(dir => path.join(dir, 'git')).find(f => fs.existsSync(f))!;
    fs.symlinkSync(git, path.join(bin, 'git'));
    snapshot(path.join(repo, baseline), { root: repo });
    const backlog = 'Docs/backlog/index.md';
    const before = gitCmd(repo, 'log', '-1', '--format=%H', '--', backlog);
    const warnings: string[] = [];
    const savedPath = process.env.PATH;
    try {
      process.env.PATH = bin;
      const res = finalise({ git: new Git(repo, { ...process.env, PATH: savedPath }), slug: 'task-one', docs, baseline,
        backlog, createPr: true, out: () => {}, err: l => warnings.push(l) });
      expect(res.pr).toBeNull();
    } finally { process.env.PATH = savedPath; }
    expect(warnings.join('\n')).toContain('could not create');
    expect(fs.readFileSync(path.join(repo, backlog), 'utf8')).toContain('- [ ] `task-one`');
    expect(gitCmd(repo, 'log', '-1', '--format=%H', '--', backlog)).toBe(before);
  });

  test('Finalise with createPr: gh\'s message and exit code are kept whole, and one warning line names it and where the rest is', () => {
    const root = tmp('finalise-gh-fails-');
    fs.mkdirSync(path.join(root, 'repo'));
    const repo = makeRepo(path.join(root, 'repo'));
    gitCmd(root, 'init', '-q', '--bare', '-b', 'main', 'origin.git');
    gitCmd(repo, 'remote', 'add', 'origin', path.join(root, 'origin.git'));
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin);
    const said = 'pull request create failed: GraphQL: No commits between main and main (createPullRequest)';
    fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\nif [ "$1 $2" = "pr create" ]; then echo "${said}" >&2; exit 1; fi\nexit 1\n`, { mode: 0o755 });
    const savedPath = process.env.PATH;
    process.env.PATH = `${bin}:${savedPath}`;
    try {
      const slug = 'task-one';
      const docs = `Docs/backlog/${slug}`;
      const log = `${docs}/logs`;
      fs.mkdirSync(path.join(repo, log), { recursive: true });
      snapshot(path.join(repo, log, 'baseline.json'), { root: repo });
      fs.writeFileSync(path.join(repo, 'new-feature.js'), 'export const hello = 1;\n');
      const kept: Array<[string, string]> = [];
      let err = '';
      const res = finalise({
        git: new Git(repo), slug, docs, baseline: `${log}/baseline.json`, backlog: 'Docs/backlog/index.md', createPr: true,
        out: () => {}, err: l => { err += `${l}\n`; }, keepError: (where, text) => { kept.push([where, text]); },
      });
      expect(res.pr).toBeNull();
      expect(kept).toEqual([['finalise: gh pr create', `gh pr create exited with 1: ${said}`]]);
      expect(err).toContain(`WARNING: could not create or detect a pull request for main: gh pr create exited with 1: ${said} (the whole message is in ${log}/errors.log)`);
    } finally { process.env.PATH = savedPath; }
  });

  test('linkPrInBrief replaces the older link in the run worktree\'s brief only, never the main checkout\'s; a brief it cannot write is logged and said, and the run goes on', () => {
    const root = tmp('pr-link-');
    fs.mkdirSync(path.join(root, 'main'));
    const main = makeRepo(path.join(root, 'main'));
    const slug = 'task-one';
    const docs = `Docs/backlog/${slug}`;
    const OLD = 'https://github.com/o/r/pull/5';
    const NEW = 'https://github.com/o/r/pull/99';
    fs.writeFileSync(path.join(main, docs, 'brief.md'), `---\npr: ${OLD}\n---\n\n# ${slug}\n`);
    gitCmd(main, 'commit', '-q', '-am', 'old link');
    const wt = path.join(root, 'wt');
    gitCmd(main, 'worktree', 'add', '-q', '-b', `sdlc/${slug}`, wt);
    fs.mkdirSync(path.join(main, '.git', 'sdlc-runs'), { recursive: true });
    fs.writeFileSync(path.join(main, '.git', 'sdlc-runs', `${slug}.json`), JSON.stringify({ slug, worktree: wt, root: main }));
    const lines: string[] = [];
    const ctx = { root: wt, docs, log: `${docs}/logs`, env: process.env, out: (l: string) => { lines.push(l); } };
    expect(linkPrInBrief(ctx, NEW)).toBe(true);
    const text = fs.readFileSync(path.join(wt, docs, 'brief.md'), 'utf8');
    expect(getPrFromBrief(text)).toBe(NEW);
    expect(text).not.toContain(OLD);
    // The main checkout keeps its committed brief, untouched.
    expect(getPrFromBrief(fs.readFileSync(path.join(main, docs, 'brief.md'), 'utf8'))).toBe(OLD);
    expect(gitCmd(main, 'status', '--porcelain')).toBe('');
    expect(lines).toEqual([]);

    // The link is written whole (a temporary file renamed over the brief): a folder that takes no new file keeps the brief as it was.
    const wtBrief = path.join(wt, docs, 'brief.md');
    fs.mkdirSync(path.join(wt, docs, 'logs'), { recursive: true });
    fs.chmodSync(path.dirname(wtBrief), 0o555);
    let linked: boolean;
    try {
      linked = linkPrInBrief(ctx, 'https://github.com/o/r/pull/100');
    } finally { fs.chmodSync(path.dirname(wtBrief), 0o755); }
    expect(linked).toBe(false);
    expect(fs.readdirSync(path.dirname(wtBrief)).sort()).toEqual(['brief.md', 'logs']);
    expect(getPrFromBrief(fs.readFileSync(wtBrief, 'utf8'))).toBe(NEW);
    expect(lines).toEqual([`WARNING: could not write the pull request link into ${wtBrief} (see ${docs}/logs/errors.log)`]);
    expect(fs.readFileSync(path.join(wt, docs, 'logs', 'errors.log'), 'utf8')).toContain(`${wtBrief}: EACCES`);
    expect(gitCmd(main, 'status', '--porcelain')).toBe('');
  });

  test('commitPrLink commits the link alone and pushes it; a failed commit or push is kept in errors.log and said, and never throws', () => {
    const root = tmp('pr-link-commit-');
    fs.mkdirSync(path.join(root, 'repo'));
    const repo = makeRepo(path.join(root, 'repo'));
    gitCmd(root, 'init', '-q', '--bare', '-b', 'main', 'origin.git');
    gitCmd(repo, 'remote', 'add', 'origin', path.join(root, 'origin.git'));
    gitCmd(repo, 'checkout', '-q', '-b', 'sdlc/task-one');
    gitCmd(repo, 'push', '-q', '-u', 'origin', 'sdlc/task-one');
    const slug = 'task-one';
    const docs = `Docs/backlog/${slug}`;
    const log = `${docs}/logs`;
    fs.mkdirSync(path.join(repo, log), { recursive: true });
    fs.writeFileSync(path.join(repo, log, '.gitignore'), '*\n');
    // Another uncommitted file is left out of the link's commit.
    fs.writeFileSync(path.join(repo, 'README.md'), '# Changed\n');
    const lines: string[] = [];
    const ctx = { root: repo, docs, log, env: process.env, slug, branch: 'sdlc/task-one', git: new Git(repo), out: (l: string) => { lines.push(l); } };
    const PR = 'https://github.com/o/r/pull/7';
    commitPrLink(ctx as never, PR);
    expect(lines).toEqual([]);
    expect(gitCmd(repo, 'log', '-1', '--format=%s')).toBe(`chore(${slug}): link pull request`);
    expect(gitCmd(repo, 'show', '--name-only', '--format=', 'HEAD')).toBe(`${docs}/brief.md`);
    expect(gitCmd(repo, 'rev-parse', 'origin/sdlc/task-one')).toBe(gitCmd(repo, 'rev-parse', 'HEAD'));
    expect(gitCmd(repo, 'status', '--porcelain')).toBe('M README.md');
    // The same link again: nothing to commit.
    const head = gitCmd(repo, 'rev-parse', 'HEAD');
    commitPrLink(ctx as never, PR);
    expect(gitCmd(repo, 'rev-parse', 'HEAD')).toBe(head);

    // A push that fails: the commit stays, the failure is kept and said.
    gitCmd(repo, 'remote', 'set-url', 'origin', path.join(root, 'missing.git'));
    commitPrLink(ctx as never, 'https://github.com/o/r/pull/8');
    expect(gitCmd(repo, 'log', '-1', '--format=%s')).toBe(`chore(${slug}): link pull request`);
    expect(lines).toEqual([`WARNING: could not push the pull request link on sdlc/task-one (see ${log}/errors.log)`]);
    expect(fs.readFileSync(path.join(repo, log, 'errors.log'), 'utf8')).toContain('push of the pull request link');

    // A commit that fails (a pre-commit hook refuses it): kept and said.
    const hooks = path.join(root, 'hooks');
    fs.mkdirSync(hooks);
    fs.writeFileSync(path.join(hooks, 'pre-commit'), '#!/bin/sh\necho refused by hook >&2\nexit 1\n', { mode: 0o755 });
    gitCmd(repo, 'config', 'core.hooksPath', hooks);
    lines.length = 0;
    commitPrLink(ctx as never, 'https://github.com/o/r/pull/9');
    expect(lines).toEqual([`WARNING: could not commit the pull request link in ${docs}/brief.md (see ${log}/errors.log)`]);
    expect(fs.readFileSync(path.join(repo, log, 'errors.log'), 'utf8')).toContain('refused by hook');
  });
});

describe('Task Archiving in Docs/backlog/index.md', () => {
  test('archiveTask moves an active item into ## Archive and unarchive moves it back', () => {
    const repo = makeRepo(tmp('archive-test-'));
    const place = { root: repo, backlogDir: 'Docs/backlog' };
    const indexFile = path.join(repo, 'Docs/backlog/index.md');

    // Initially active
    expect(isArchivedInIndex(fs.readFileSync(indexFile, 'utf8'), 'task-one')).toBe(false);

    // Archive it
    const ok = archiveTask(place, 'task-one');
    expect(ok).toBe(true);

    const archivedText = fs.readFileSync(indexFile, 'utf8');
    expect(archivedText).toContain('## Archive');
    expect(archivedText).toContain('- [x] `task-one`');
    expect(isArchivedInIndex(archivedText, 'task-one')).toBe(true);

    // Verify backlog parsing keeps the item and marks it archived
    const parsed = backlogItems({ root: repo, backlogDir: 'Docs/backlog', branchPrefix: 'sdlc/' });
    expect(parsed?.items.length).toBe(1);
    expect(parsed?.items[0].slug).toBe('task-one');
    expect(parsed?.items[0].archived).toBe(true);

    // Unarchive
    const unok = unarchiveTask(place, 'task-one');
    expect(unok).toBe(true);

    const unarchivedText = fs.readFileSync(indexFile, 'utf8');
    expect(isArchivedInIndex(unarchivedText, 'task-one')).toBe(false);
  });

  test('archiveCompleted archives completed tasks and respects olderThanDays', () => {
    const repo = makeRepo(tmp('archive-bulk-'));
    const place = { root: repo, backlogDir: 'Docs/backlog' };
    const indexFile = path.join(repo, 'Docs/backlog/index.md');

    // Add multiple items: one pending, two completed
    fs.writeFileSync(indexFile, `# Backlog\n\n- [ ] \`pending-1\` - Feature: P\n- [x] \`done-1\` - Feature: D1\n- [x] \`done-2\` - Feature: D2\n`);
    fs.mkdirSync(path.join(repo, 'Docs/backlog/done-1'), { recursive: true });
    fs.mkdirSync(path.join(repo, 'Docs/backlog/done-2'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'Docs/backlog/done-1/brief.md'), '# d1\n');
    fs.writeFileSync(path.join(repo, 'Docs/backlog/done-2/brief.md'), '# d2\n');

    const res = archiveCompleted(place, { all: true });
    expect(res.count).toBe(2);
    expect(res.archived).toEqual(['done-1', 'done-2']);

    const text = fs.readFileSync(indexFile, 'utf8');
    expect(text).toContain('- [ ] `pending-1`');
    expect(text).toContain('## Archive\n\n- [x] `done-1`');
    expect(text).toContain('- [x] `done-2`');
  });

  test('CLI archive and unarchive commands work as expected', async () => {
    const repo = makeRepo(tmp('archive-cli-'));
    let out = '';
    let err = '';
    const io = { out: s => { out += s; }, err: s => { err += s; }, cwd: repo };

    const code = await main(['archive', 'task-one'], io);
    expect(code).toBe(0);
    expect(err).toBe('');
    expect(out).toContain('Archived task-one');

    out = '';
    const unCode = await main(['unarchive', 'task-one'], io);
    expect(unCode).toBe(0);
    expect(out).toContain('Unarchived task-one');
  });
});

describe('Resilient Completed Tasks view', () => {
  test('listCompletedTasks and getCompletedTaskDetail work directly from git without .git/sdlc-runs', () => {
    const repo = makeRepo(tmp('completed-resilient-'));
    const slug = 'feature-foo';
    const branch = `sdlc/${slug}`;

    // Create branch and make commits on it
    gitCmd(repo, 'checkout', '-q', '-b', branch);
    fs.writeFileSync(path.join(repo, 'foo.ts'), 'export const foo = 1;\n');
    gitCmd(repo, 'add', 'foo.ts');
    gitCmd(repo, 'commit', '-q', '-m', `feat(${slug}): implement foo`);

    // Switch back to main and mark in index
    gitCmd(repo, 'checkout', '-q', 'main');
    fs.mkdirSync(path.join(repo, 'Docs/backlog', slug), { recursive: true });
    fs.writeFileSync(path.join(repo, 'Docs/backlog', slug, 'brief.md'), `---\npr: https://github.com/example/repo/pull/77\n---\n\n# ${slug}\nType: feature\n`);
    fs.appendFileSync(path.join(repo, 'Docs/backlog/index.md'), `- [x] \`${slug}\` - Feature: Foo feature\n`);
    gitCmd(repo, 'add', '-A');
    gitCmd(repo, 'commit', '-q', '-m', `chore: finish ${slug}`);

    // Create a context where .git/sdlc-runs has NO records at all
    const ctx = runContext(repo);
    expect(fs.existsSync(path.join(ctx.reg, `${slug}.json`))).toBe(false);

    // List completed tasks derives info cleanly
    const completed = listCompletedTasks(ctx);
    const task = completed.find(t => t.slug === slug);
    expect(task).toBeDefined();
    expect(task?.pr).toBe('https://github.com/example/repo/pull/77');
    expect(task?.branch).toBe(branch);

    // Detail derives commits and diff directly from git
    const detail = getCompletedTaskDetail(ctx, slug);
    expect(detail.slug).toBe(slug);
    expect(detail.pr).toBe('https://github.com/example/repo/pull/77');
    expect(detail.commits.length).toBeGreaterThan(0);
    expect(detail.commits[0].message).toContain(`feat(${slug})`);
    expect(detail.files.some(f => f.path === 'foo.ts')).toBe(true);
  });
});
