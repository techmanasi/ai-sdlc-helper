// Triage uses the project's Claude model and effort, and says when the project's agent is another one.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { triageAgent, triageModelArgs } from '../src/triage.js';

const project = (agent: object): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdlc-triage-agent-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
  fs.writeFileSync(path.join(dir, 'sdlc.config.json'), JSON.stringify({ agent }));
  return dir;
};
const env = { HOME: os.tmpdir(), PATH: '' };

describe('the agent of a triage', () => {
  test("a claude project's model and effort are used; --model replaces the model", () => {
    const root = project({ harness: 'claude', model: 'haiku', effort: 'low' });
    expect(triageModelArgs(triageAgent(root, env))).toEqual(['--model', 'haiku', '--effort', 'low']);
    expect(triageModelArgs(triageAgent(root, env, 'opus'))).toEqual(['--model', 'opus', '--effort', 'low']);
  });

  test("another agent's model is not handed to claude, and the note says who runs", () => {
    const agent = triageAgent(project({ harness: 'codex', model: 'gpt-6-sol', effort: 'ultra' }), env);
    expect(triageModelArgs(agent)).toEqual([]);
    expect(agent.note).toContain("not on this project's agent, codex");
  });

  test('an unknown --model is refused', () => {
    expect(triageAgent(project({ harness: 'claude' }), env, 'no-such-model').problem).toContain('is not a Claude model');
  });
});
