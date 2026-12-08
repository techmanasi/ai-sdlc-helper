import { expect, test, vi } from 'vitest';
import { previewRun, routeSlug, runEventHandlers } from '../web/ui/src/runPage.js';

test('a malformed route slug can be reported without interrupting rendering', () => {
  expect(routeSlug('my%2Ditem')).toBe('my-item');
  expect(routeSlug('%ZZ')).toBeNull();
});

test('run stream problems reach the error display', () => {
  const report = vi.fn();
  runEventHandlers(vi.fn(), report).problem?.({ message: 'cannot read run' });
  expect(report).toHaveBeenCalledWith('cannot read run');
});

test('a rejected preview request reaches the error display', async () => {
  const report = vi.fn();
  await previewRun(Promise.reject(new Error('run is unavailable')), vi.fn(), report);
  expect(report).toHaveBeenCalledWith('run is unavailable');
});
