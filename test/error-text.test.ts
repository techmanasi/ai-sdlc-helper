// A refused request reads as its message, never as the raw reply.
import { expect, test } from 'vitest';
import { errorText } from '../web/ui/src/errorText.js';

test('error, a list of errors, else the text or the status', () => {
  expect(errorText({ error: 'no' }, '{"error":"no"}', '400')).toBe('no');
  expect(errorText({ ok: false, errors: ['changed since you opened it', 'x'] }, '{...}', '400')).toBe('changed since you opened it; x');
  expect(errorText(null, 'gateway down', '502')).toBe('gateway down');
  expect(errorText(null, '', '502 Bad Gateway')).toBe('502 Bad Gateway');
});

test('command failures show stderr and message-less refusals show the HTTP status', () => {
  expect(errorText({ err: ['git refused', 'check the branch'], projects: [] }, '{...}', '409 Conflict')).toBe('git refused; check the branch');
  expect(errorText({ ok: false, archived: false }, '{...}', '400 Bad Request')).toBe('400 Bad Request');
});
