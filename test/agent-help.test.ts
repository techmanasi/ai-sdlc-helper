// A missing or signed-out agent CLI says which one it is and what to run.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { extractAgentFailure } from '../src/pipeline/agent.js';
import { agentSetupProblem, explainAgentFailure } from '../src/pipeline/agent-help.js';
import { stageRecoveryHint } from '../src/pipeline/hints.js';
import { unconfirmedSignIns } from '../web/ui/src/stageAgent.js';

describe('explaining a failed agent', () => {
  // The messages the CLIs gave when signed out or missing (release check, 2026-12-07).
  test.each([
    ['claude', 'Not logged in · Please run /login', 'claude is not signed in: run claude auth login'],
    ['codex', 'Reconnecting... 2/5 (unexpected status 401 Unauthorized: Missing bearer or basic authentication in header)', 'codex is not signed in: run codex login'],
    ['agy', 'authentication failed or timed out', 'agy is not signed in: run agy and sign in'],
    ['agy', 'Eligibility check failed: Your current account is not eligible for Antigravity. Verify your account to continue.', 'agy is not signed in: run agy and sign in, or verify your account'],
    ['opencode', 'spawn opencode ENOENT', 'opencode is not installed or not on PATH: install OpenCode'],
  ])('%s: %s', (agent, said, expected) => {
    const line = explainAgentFailure(agent, said);
    expect(line).toContain(expected);
    expect(line).toContain(said);
  });

  test('any other failure, and a refused custom-provider key, stay as the agent said them', () => {
    expect(explainAgentFailure('codex', 'stream disconnected')).toBe('stream disconnected');
    expect(explainAgentFailure('claude', '401 Unauthorized', [], { custom: true })).toBe('401 Unauthorized');
  });

  test("claude's refusal is read from its result", () => {
    const base = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sdlc-help-')), 'spec');
    fs.writeFileSync(`${base}.json`, JSON.stringify({ type: 'result', is_error: true, result: 'Not logged in · Please run /login' }));
    expect(extractAgentFailure(base, 1).summary).toBe('Not logged in · Please run /login');
  });

  test("claude's refusal is read when it is plain text, as in the agent check", () => {
    const base = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sdlc-help-')), 'agent-check');
    fs.writeFileSync(`${base}.json`, 'Not logged in · Please run /login\n');
    fs.writeFileSync(`${base}.err`, '');
    expect(extractAgentFailure(base, 1).summary).toBe('Not logged in · Please run /login');
  });

  test('the recovery hint gives the same fix, not an edit of the brief', () => {
    const stopped = `agent check: codex failed before the stage started: ${explainAgentFailure('codex', '401 Unauthorized')}`;
    const runOut = ['SDLC: item on branch sdlc/item', stopped];
    expect(agentSetupProblem(stopped)?.agent).toBe('codex');
    const hint = stageRecoveryHint({ slug: 'item', stage: 'Spec', state: 'failed', exitCode: 1, runOut });
    expect(hint.diagnosis).toBe('codex is not signed in.');
    expect(hint.manualAction?.instruction).toContain('Run codex login, then retry.');
    expect(JSON.stringify(hint)).not.toContain('brief.md');
  });
});

test('a project is not called ready while an agent sign-in is unconfirmed', () => {
  const checks = [{ name: 'codex sign-in', ok: false }, { name: 'claude sign-in', ok: true }, { name: 'gh sign-in', ok: false }, { name: 'opencode models', ok: false }];
  expect(unconfirmedSignIns(checks)).toEqual(['codex', 'opencode']);
});
