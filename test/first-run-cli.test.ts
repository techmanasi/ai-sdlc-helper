import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { expect, test } from 'vitest';
import { globToRegex } from '../src/config/globs.js';
import { tmp } from './helpers.js';

// A timeout keeps a parser regression from wedging the entire test process.
function compile(glob: string): RegExp {
  return new RegExp(vm.runInNewContext('globToRegex(glob)', { globToRegex, glob }, { timeout: 250 }));
}

test('first-run glob reports an unmatched brace and names the pattern to correct', () => {
  expect(() => compile('src/{a,b')).toThrow(/unmatched.*src\/\{a,b/);
});

test('first-run glob compiles nested brace alternatives', () => {
  const regex = compile('**/*.{test,spec}.{js,{ts,tsx}}');
  for (const file of ['a.test.js', 'src/x.spec.ts', 'x.test.tsx']) expect(regex.test(file)).toBe(true);
  for (const file of ['x.spec.jsx', 'x.ts']) expect(regex.test(file)).toBe(false);
});

test('first-run --version reads the package in an installation path containing spaces', () => {
  const dir = tmp('sdlc install ');
  fs.cpSync('dist', path.join(dir, 'dist'), { recursive: true });
  fs.copyFileSync('package.json', path.join(dir, 'package.json'));
  const r = spawnSync(process.execPath, [path.join(dir, 'dist/bin.js'), '--version'], { encoding: 'utf8' });
  expect(r.status, r.stderr).toBe(0);
  expect(r.stdout.trim()).toBe(JSON.parse(fs.readFileSync('package.json', 'utf8')).version);
});
