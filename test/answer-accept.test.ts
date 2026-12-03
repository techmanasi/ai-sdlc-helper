import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { answerQuestions, parseQuestions, acceptedAnswer } from '../src/runs/view.js';
import { buildAnswers, isAnswered, isAccepted, shownText, savedAcceptance, acceptAllAnswers, answersQuestions } from '../web/ui/src/accept.js';

const sample = '### Q1: A\nbody\n**Suggested:** use X\n**Answer:**\n\n### Q2: B\nbody\n**Suggested:** use Y\n**Answer:**\n';
function tmp(): string {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'acc-')), 'questions.md');
  fs.writeFileSync(f, sample);
  return f;
}

describe('accepting a suggestion with additional input', () => {
  test('an accepted question stores the suggestion and the typed text as additional input', () => {
    const f = tmp();
    const r = answerQuestions(f, { 1: 'but keep the old name' }, [1]);
    const qs = parseQuestions(fs.readFileSync(f, 'utf8'));
    expect(qs[0].answer).toBe('Accepted the suggestion: use X Additional input: but keep the old name');
    expect(qs[1].answer).toBe('');
    expect(r).toEqual({ total: 2, answered: 1 });
  });

  test('accepted with no typed text stores just the suggestion', () => {
    const f = tmp();
    answerQuestions(f, {}, [1, 2]);
    expect(parseQuestions(fs.readFileSync(f, 'utf8')).map(q => q.answer)).toEqual(['Accepted the suggestion: use X', 'Accepted the suggestion: use Y']);
  });

  test('an unknown accepted number throws', () => {
    expect(() => answerQuestions(tmp(), {}, [9])).toThrow(/no question 9/);
  });

  test('no suggestion text falls back to the accept keyword', () => {
    expect(acceptedAnswer('', '')).toBe('accept');
  });

  test('the panel builds accepted numbers and keeps typed text as the extra', () => {
    const qs = [{ n: 1, answer: '', suggested: 'use X' }, { n: 2, answer: '', suggested: 'use Y' }];
    const d = { typed: { 1: ' more ', 2: 'own answer' }, accepted: { 1: true } };
    expect(buildAnswers(qs, d)).toEqual({ answers: { 1: 'more', 2: 'own answer' }, accepted: [1] });
    expect(isAnswered(qs[0], { typed: {}, accepted: { 1: true } })).toBe(true);
    expect(isAnswered(qs[1], { typed: {}, accepted: {} })).toBe(false);
  });

  test('the accepted state survives a save and a reload: it is read back from the Answer line', () => {
    const f = tmp();
    answerQuestions(f, { 1: 'more' }, [1, 2]);
    const [q1, q2] = parseQuestions(fs.readFileSync(f, 'utf8'));
    expect(savedAcceptance(q1)).toEqual({ accepted: true, extra: 'more' });
    expect(savedAcceptance(q2)).toEqual({ accepted: true, extra: '' });
    const fresh = { typed: {}, accepted: {} };
    expect(isAccepted(q1, fresh)).toBe(true);
    expect(shownText(q1, fresh)).toBe('more');
    // saving the reloaded panel unchanged writes the same lines
    const before = fs.readFileSync(f, 'utf8');
    const body = buildAnswers([q1, q2], fresh);
    answerQuestions(f, Object.fromEntries(Object.entries(body.answers)), body.accepted);
    expect(fs.readFileSync(f, 'utf8')).toBe(before);
  });

  test('a typed answer that is not an acceptance is not shown as accepted; a click overrides the saved state', () => {
    const q = { n: 1, answer: 'my own answer', suggested: 'use X' };
    expect(isAccepted(q, { typed: {}, accepted: {} })).toBe(false);
    const saved = { n: 1, answer: 'Accepted the suggestion: use X', suggested: 'use X' };
    expect(isAccepted(saved, { typed: {}, accepted: { 1: false } })).toBe(false);
  });
});

test('accept all suggestions answers the waiting questions only', () => {
  expect(acceptAllAnswers([{ n: 1, suggested: '24h' }, { n: 2, suggested: '' }])).toEqual({ answers: { 2: 'accept' }, accepted: [1] });
  expect(answersQuestions({ env: { SDLC_AUTO_ACCEPT: '1' } })).toBe(true);
  expect(answersQuestions({})).toBe(false);
});
