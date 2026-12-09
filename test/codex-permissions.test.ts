import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { resolve } from '../src/config/settings.js';
import { agentSources, mergeAgent } from '../src/config/personal.js';
import { saveProblems, startProblems } from '../src/config/agent-check.js';
import { fixture, pipeline, LOG } from './pipeline-fixture.js';

const env = { HOME: os.tmpdir(), PATH: '', AI_SDLC_HELPER_CONFIG_DIR: path.join(os.tmpdir(), 'codex-permissions-no-registry') };
function project(agent: object = {}, review: object = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-permissions-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
  fs.writeFileSync(path.join(dir, 'sdlc.config.json'), JSON.stringify({ agent, review }));
  return dir;
}
const stage = (name: string) => ({ stages: { [name]: { harness: 'codex' } } });

describe('Codex auto approval', () => {
  it('C1 defaults to false', () => {
    expect(resolve(project(), { env }).config).toMatchObject({ agent: { allowCodexAutoApprove: false } });
  });
  it('C2 accepts project opt-in', () => {
    expect(resolve(project({ allowCodexAutoApprove: true }), { env }).config).toMatchObject({ agent: { allowCodexAutoApprove: true } });
  });
  it.each([
    ['C3', 'project string', 'true', false], ['C4', 'project number', 1, false],
    ['C5', 'personal string', 'true', true], ['C6', 'personal number', 1, true],
  ])('%s rejects %s', (_id, _name, value, personal) => {
    const dir = project(personal ? {} : { allowCodexAutoApprove: value });
    const result = resolve(dir, { env: { ...env, ...(personal ? { SDLC_PERSONAL_AGENT: JSON.stringify({ allowCodexAutoApprove: value }) } : {}) } });
    expect(result.errors.join('\n')).toContain('agent.allowCodexAutoApprove: must be true or false');
  });
  it.each([
    ['C7', false, undefined, '1', true], ['C8', true, undefined, '0', false],
    ['C9', true, false, undefined, false], ['C10', false, false, '1', true],
    ['C11', true, true, '0', false], ['C12', true, undefined, '', true],
  ])('%s applies precedence', (_id, file, personal, variable, expected) => {
    const e = { ...env, ...(personal === undefined ? {} : { SDLC_PERSONAL_AGENT: JSON.stringify({ allowCodexAutoApprove: personal }) }), ...(variable === undefined ? {} : { SDLC_ALLOW_CODEX_AUTO_APPROVE: variable }) };
    expect(resolve(project({ allowCodexAutoApprove: file }), { env: e }).config).toMatchObject({ agent: { allowCodexAutoApprove: expected } });
  });
  it('C13 rejects an invalid environment value', () => {
    expect(resolve(project(), { env: { ...env, SDLC_ALLOW_CODEX_AUTO_APPROVE: 'yes' } }).errors.join('\n')).toContain('SDLC_ALLOW_CODEX_AUTO_APPROVE: must be 0 or 1');
  });
  it('C14 records personal false as the winning source', () => {
    const personal = { allowCodexAutoApprove: false };
    const merged = mergeAgent({ allowCodexAutoApprove: true }, personal);
    expect(merged).toMatchObject(personal);
    expect(agentSources(merged, personal)).toMatchObject({ allowCodexAutoApprove: 'personal' });
  });
  it('C15 records the project source', () => {
    expect(agentSources(mergeAgent({ allowCodexAutoApprove: true }, undefined), undefined)).toMatchObject({ allowCodexAutoApprove: 'project' });
  });
  it('C16 groups affected stages and gives the complete refusal guidance', async () => {
    const dir = project({ stages: { spec: { harness: 'codex' }, plan: { harness: 'codex' } } });
    const problems = await startProblems(dir, env);
    expect(problems).toHaveLength(1);
    for (const text of ['stage spec', '(and 1 more stage)', '--approve-for-me', 'workspace-write', 'per-command', 'agent.allowCodexAutoApprove: true', 'SDLC_ALLOW_CODEX_AUTO_APPROVE=1']) expect(problems[0]).toContain(text);
  });
  it.each([
    ['C17', { SDLC_ALLOW_CODEX_AUTO_APPROVE: '1' }, {}],
    ['C18', {}, { allowCodexAutoApprove: true }],
    ['C19', { SDLC_PERSONAL_AGENT: JSON.stringify({ allowCodexAutoApprove: true }) }, {}],
  ])('%s permits an opted-in Codex stage', async (_id, extra, agent) => {
    const dir = project({ ...stage('spec'), ...agent });
    expect((await startProblems(project(stage('spec')), env)).join('\n')).toContain('stage spec');
    expect(await startProblems(dir, { ...env, ...extra })).toEqual([]);
  });
  it.each(['spec', 'plan', 'red-tests', 'implement', 'test-repair', 'review', 'resolve-conflicts'].map((s, i) => [`C${20 + i}`, s]))('%s refuses eligible stage %s', async (_id, s) => {
    expect((await startProblems(project(stage(s), { mode: 'single' }), env)).join('\n')).toContain(`stage ${s}`);
  });
  it('C27 excludes read-only stages in multi review and includes its summary', async () => {
    const names = ['test-audit', 'review', 'review-2', 'review-3', 'review-4', 'review-5', 'resolve-review-1', 'resolve-review-2', 'resolve-review-3', 'resolve-review-4', 'resolve-review-5', 'resolve-judge', 'review-summary'];
    const stages = Object.fromEntries(names.map(s => [s, { harness: 'codex' }]));
    const lines = await startProblems(project({ stages }, { mode: 'multi' }), env);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('stage review-summary');
    expect(lines[0]).not.toContain('more stage');
  });
  it('C28 skips an earlier Spec stage from Review', async () => {
    const dir = project(stage('spec'), { maxLoops: 0 });
    expect((await startProblems(dir, env, 'spec')).join('\n')).toContain('stage spec');
    expect(await startProblems(dir, env, 'review')).toEqual([]);
  });
  it.each([['C29', 'spec'], ['C30', 'finalise'], ['C31', 'resolve-conflicts']] as const)('%s checks Resolve conflicts from %s', async (_id, from) => {
    expect((await startProblems(project(stage('resolve-conflicts')), env, from)).join('\n')).toContain('stage resolve-conflicts');
  });
  it.each([['C32', 'red-tests'], ['C33', 'implement'], ['C34', 'test-repair']])('%s checks Review fix loop stage %s', async (_id, s) => {
    const dir = project(stage(s), { maxLoops: 1 });
    expect((await startProblems(dir, env, 'review')).join('\n')).toContain(`stage ${s}`);
    expect(await startProblems(project(stage(s), { maxLoops: 0 }), env, 'review')).toEqual([]);
    expect(await startProblems(dir, env, 'finalise')).toEqual([]);
  });
  it.each([['C35', { AGENT_PLAN: 'codex' }, 'plan'], ['C36', { SDLC_FORCE_AGENT: 'codex' }, 'spec']])('%s checks environment harness overrides', async (_id, extra, s) => {
    expect((await startProblems(project(), { ...env, ...extra })).join('\n')).toContain(`stage ${s}`);
  });
  it('C37 forced Claude overrides project Codex', async () => {
    const dir = project(stage('spec'));
    expect((await startProblems(dir, env)).join('\n')).toContain('stage spec');
    expect(await startProblems(dir, { ...env, SDLC_FORCE_AGENT: 'claude' })).toEqual([]);
  });
  it('C38 saving Codex settings remains possible', async () => {
    expect((await startProblems(project(stage('spec')), env)).join('\n')).toContain('stage spec');
    expect(await saveProblems({}, { harness: 'codex' }, env)).toEqual([]);
  });
  it('C39 refuses the pipeline before any stage and records the error', async () => {
    const f = fixture();
    const spawnAgent = vi.fn(async () => 1);
    const result = await pipeline(f, { AGENT_PLAN: 'codex' }, { spawnAgent });
    expect(result.status).toBe(1);
    expect(spawnAgent).not.toHaveBeenCalled();
    expect(result.stderr).toContain('stage plan');
    expect(fs.readFileSync(path.join(f.dir, LOG, 'errors.log'), 'utf8')).toContain('SDLC_ALLOW_CODEX_AUTO_APPROVE=1');
  });
  it('C40 permits a stage already in bypass mode', async () => {
    const f = fixture();
    const spawnAgent = vi.fn(async () => 1);
    expect((await pipeline(f, { AGENT_SPEC: 'codex' }, { spawnAgent })).stderr).toContain('stage spec');
    fs.mkdirSync(path.join(f.dir, LOG), { recursive: true });
    fs.writeFileSync(path.join(f.dir, LOG, 'permissions.json'), JSON.stringify({ pending: [], allow: [], bypass: ['spec'], denied: [] }));
    await pipeline(f, { AGENT_SPEC: 'codex' }, { spawnAgent });
    expect(spawnAgent).toHaveBeenCalledWith(expect.objectContaining({ command: 'codex' }));
  });
});
