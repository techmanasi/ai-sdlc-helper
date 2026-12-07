// Agents the user declares as JSON manifests in <config dir>/harnesses/. Data only: nothing in that folder is imported.
import fs from 'node:fs';
import path from 'node:path';
import { configDir } from '../../configDir.js';
import { HARNESS_IDS } from '../../config/settings.js';
import { DeclarativeHarness } from './declarative.js';
import { defaultRegistry } from './registry.js';
import type { DeclarativeHarnessManifest } from './types.js';

const BUILT_IN = new Set(['claude', 'agy', 'codex', 'opencode']);

/** What keeps <m> from being used as an agent, or null. */
function manifestProblem(m: Partial<DeclarativeHarnessManifest> | null): string | null {
  if (!m || typeof m !== 'object') return 'not an object';
  if (typeof m.id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(m.id)) return '"id" must be lowercase letters, digits and dashes';
  if (BUILT_IN.has(m.id)) return `"${m.id}" is a built-in agent`;
  if (typeof m.name !== 'string' || !m.name) return '"name" is missing';
  if (typeof m.binary !== 'string' || !m.binary) return '"binary" is missing';
  if (!m.flags || typeof m.flags !== 'object') return '"flags" is missing';
  return null;
}

/** Registers the declared agents so settings, flags and the UI accept them. Returns a line for every file that was not used. */
export function loadDeclaredAgents(env: NodeJS.ProcessEnv = process.env): string[] {
  const dir = path.join(configDir(env), 'harnesses');
  let files: string[];
  try { files = fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort(); } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? [] : [`declared agents: cannot read ${dir}: ${(e as Error).message}`];
  }
  const warnings: string[] = [];
  for (const f of files) {
    const file = path.join(dir, f);
    let manifest: DeclarativeHarnessManifest;
    try { manifest = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { warnings.push(`declared agents: ${file} is not used: ${(e as Error).message}`); continue; }
    const problem = manifestProblem(manifest);
    if (problem) { warnings.push(`declared agents: ${file} is not used: ${problem}`); continue; }
    defaultRegistry.register(new DeclarativeHarness(manifest));
    if (!HARNESS_IDS.includes(manifest.id)) HARNESS_IDS.push(manifest.id);
  }
  return warnings;
}
