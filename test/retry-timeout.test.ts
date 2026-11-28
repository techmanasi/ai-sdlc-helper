// "Raise timeout" sends a longer limit for the retried stage's next agent only.
import { expect, test } from 'vitest';
import { RETRY_TIMEOUT_ENV, takeRetryTimeout } from '../src/pipeline/agent.js';

test('the retried stage gets the longer limit once; later rounds and other stages keep the usual one', () => {
  const ctx = { env: { [RETRY_TIMEOUT_ENV]: 'implement:3600000' } };
  expect(takeRetryTimeout(ctx, 'review')).toBeUndefined();
  expect(takeRetryTimeout(ctx, 'implement')).toBe(3600000);
  expect(takeRetryTimeout(ctx, 'implement')).toBeUndefined();
});

test('no limit when the variable is missing or malformed', () => {
  expect(takeRetryTimeout({ env: {} }, 'implement')).toBeUndefined();
  for (const v of ['implement', 'implement:', 'implement:0', 'implement:abc', ':3600000']) {
    expect(takeRetryTimeout({ env: { [RETRY_TIMEOUT_ENV]: v } }, 'implement')).toBeUndefined();
  }
});
