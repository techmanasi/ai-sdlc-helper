// The wait panel's words are a pure function of the wait record in status.json (via the API). This checks the real
// module the UI imports: no countdown, waited-so-far from wait.since only, and no time that the record did not carry.
import { describe, expect, test } from 'vitest';
import type { WaitView } from '../web/ui/src/api.js';
import { waitedText, waitText } from '../web/ui/src/waitPanel.js';

const wait = (over: Partial<WaitView> = {}): WaitView => ({
  reason: 'usage-limit',
  since: '2026-11-28T10:00:00.000Z',
  ...over,
});

describe('waitText', () => {
  test('names the limit from the record and nothing else when there is no reset time', () => {
    expect(waitText(wait())).toBe('Waiting for the usage limit to reset');
    expect(waitText(wait({ until: 'not-a-date' }))).toBe('Waiting for the usage limit to reset');
  });

  test('adds the reset clock time only when the record parsed one', () => {
    const until = new Date(2026, 10, 28, 1, 10, 0).toISOString();
    expect(waitText(wait({ until }))).toBe('Waiting for the usage limit to reset · resets 01:10');
    const midnight = new Date(2026, 10, 28, 0, 5, 0).toISOString();
    expect(waitText(wait({ until: midnight }))).toBe('Waiting for the usage limit to reset · resets 00:05');
  });

  test('is silent without a wait record or for a reason it does not know', () => {
    expect(waitText(null)).toBe('');
    expect(waitText(undefined)).toBe('');
    // an unknown reason cannot be described truthfully, so the panel stays empty
    expect(waitText({ reason: 'unknown', since: '' } as unknown as WaitView)).toBe('');
  });

  test('never renders a countdown or a waited-so-far duration', () => {
    const until = new Date(2026, 10, 28, 1, 10, 0).toISOString();
    const first = waitText(wait({ until }));
    const second = waitText(wait({ until }));
    expect(first).toBe(second);
    expect(first).not.toMatch(/\d+\s*(s|sec|second|min|minute|h|hour|left|remaining|ago|elapsed)/i);
  });
});

describe('waitedText', () => {
  const sinceMs = Date.parse('2026-11-28T10:00:00.000Z');

  test('says less than a minute under 60 seconds, including 0 seconds', () => {
    expect(waitedText(wait(), sinceMs)).toBe('Waited less than a minute so far');
    expect(waitedText(wait(), sinceMs + 59_999)).toBe('Waited less than a minute so far');
  });

  test('floors minutes under one hour', () => {
    expect(waitedText(wait(), sinceMs + 60_000)).toBe('Waited 1 min so far');
    expect(waitedText(wait(), sinceMs + Math.round(12.9 * 60_000))).toBe('Waited 12 min so far');
  });

  test('formats hours and padded minutes at 60 minutes or more', () => {
    expect(waitedText(wait(), sinceMs + 60 * 60_000)).toBe('Waited 1 h 00 min so far');
    expect(waitedText(wait(), sinceMs + 65 * 60_000)).toBe('Waited 1 h 05 min so far');
  });

  test('returns empty string when wait, reason, or since is missing, invalid, or in the future', () => {
    expect(waitedText(null, sinceMs)).toBe('');
    expect(waitedText(undefined, sinceMs)).toBe('');
    expect(waitedText({ reason: 'other', since: '2026-11-28T10:00:00.000Z' } as unknown as WaitView, sinceMs + 60_000)).toBe('');
    expect(waitedText(wait({ since: '' }), sinceMs + 60_000)).toBe('');
    expect(waitedText(wait({ since: undefined as unknown as string }), sinceMs + 60_000)).toBe('');
    expect(waitedText(wait({ since: 'not-a-date' }), sinceMs + 60_000)).toBe('');
    expect(waitedText(wait(), sinceMs - 1)).toBe('');
  });
});
