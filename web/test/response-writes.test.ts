import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { sendStatic, writeEvent } from '../server/http.js';

test('an ended event response skips the write and releases its waiter', () => {
  const res = new http.ServerResponse({ method: 'GET' } as http.IncomingMessage);
  res.end();
  const write = vi.spyOn(res, 'write').mockReturnValue(false);
  const done = vi.fn();
  writeEvent(res, 'event', done);
  expect(write).not.toHaveBeenCalled();
  expect(done).toHaveBeenCalledOnce();
});

test('a failed static read reports the cause and closes the partial response', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'static-read-'));
  fs.writeFileSync(path.join(dir, 'asset.txt'), 'asset');
  const input = fs.createReadStream(path.join(dir, 'missing.txt'));
  const closed = new Promise<void>(resolve => input.once('close', resolve));
  const open = vi.spyOn(fs, 'createReadStream').mockReturnValue(input);
  const res = new http.ServerResponse({ method: 'GET', headers: {} } as http.IncomingMessage);
  const destroy = vi.spyOn(res, 'destroy');
  const warn = vi.spyOn(process.stdout, 'write');
  try {
    sendStatic(res, dir, '/asset.txt');
    await closed;
    expect(destroy).toHaveBeenCalled();
    expect(warn.mock.calls.map(([s]) => s).join('')).toContain('ENOENT');
  } finally { open.mockRestore(); warn.mockRestore(); }
});

test('a synchronous event write failure is reported and the waiter is released', () => {
  const res = new http.ServerResponse({ method: 'GET' } as http.IncomingMessage);
  vi.spyOn(res, 'write').mockImplementation(() => { throw new Error('stream unavailable'); });
  const report = vi.spyOn(process.stdout, 'write');
  try {
    const done = vi.fn();
    writeEvent(res, 'event', done);
    expect(done).toHaveBeenCalledOnce();
    expect(report.mock.calls.map(([s]) => s).join('')).toContain('stream unavailable');
  } finally { report.mockRestore(); }
});

test('an event write callback reports a transport error and releases the waiter', async () => {
  const res = new http.ServerResponse({ method: 'GET' } as http.IncomingMessage);
  vi.spyOn(res, 'write').mockImplementation((_text, callback?: BufferEncoding | ((err: Error) => void)) => {
    if (typeof callback === 'function') queueMicrotask(() => callback(new Error('socket write failed')));
    return false;
  });
  const report = vi.spyOn(process.stdout, 'write');
  try {
    await new Promise<void>(done => writeEvent(res, 'event', done));
    expect(report.mock.calls.map(([s]) => s).join('')).toContain('socket write failed');
  } finally { report.mockRestore(); }
});
