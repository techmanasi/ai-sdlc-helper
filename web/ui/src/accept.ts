import type { Question } from './api.js';

/** What the questions panel holds per question: the text typed, and whether the suggestion is accepted. */
export interface AnswerDraft { typed: Record<number, string>; accepted: Record<number, boolean> }
type Q = Pick<Question, 'n' | 'answer' | 'suggested'>;

/**
 * What a saved Answer line says about acceptance: `Accepted the suggestion: <suggested>` with an optional
 * ` Additional input: <text>`, or the bare `accept` an older save wrote. This is what keeps the button state after a reload.
 */
export function savedAcceptance(q: Q): { accepted: boolean; extra: string } {
  const answer = (q.answer || '').trim();
  const suggested = (q.suggested || '').trim();
  if (!answer || !suggested) return { accepted: false, extra: '' };
  if (answer === 'accept') return { accepted: true, extra: '' };
  const base = `Accepted the suggestion: ${suggested}`;
  if (answer === base) return { accepted: true, extra: '' };
  if (answer.startsWith(`${base} Additional input: `)) return { accepted: true, extra: answer.slice(base.length + ' Additional input: '.length) };
  return { accepted: false, extra: '' };
}

/** Whether the suggestion shows as accepted: the click made in this panel, else what was saved. */
export function isAccepted(q: Q, d: AnswerDraft): boolean {
  if (!q.suggested) return false;
  return d.accepted[q.n] !== undefined ? d.accepted[q.n] : savedAcceptance(q).accepted;
}

/** The text in the box: what was typed, else the saved additional input (accepted) or the saved answer. */
export function shownText(q: Q, d: AnswerDraft): string {
  if (d.typed[q.n] !== undefined) return d.typed[q.n];
  const saved = savedAcceptance(q);
  return saved.accepted ? saved.extra : (q.answer || '');
}

/** A question counts as answered when its suggestion is accepted or it has an answer (typed or already saved). */
export function isAnswered(q: Q, d: AnswerDraft): boolean {
  return isAccepted(q, d) || !!shownText(q, d).trim();
}

/** The body of an answers request: accepted question numbers, and the text typed (additional input for an accepted one). */
export function buildAnswers(questions: Q[], d: AnswerDraft): { answers: Record<number, string>; accepted: number[] } {
  const answers: Record<number, string> = {};
  const accepted: number[] = [];
  for (const q of questions) {
    const text = shownText(q, d).trim();
    if (isAccepted(q, d)) accepted.push(q.n);
    if (text) answers[q.n] = text;
  }
  return { answers, accepted };
}

/**
 * "Accept all suggestions" for the questions waiting now: a suggested one is accepted, one without says accept. It
 * answers these questions only and never switches auto-accept on.
 */
export function acceptAllAnswers(questions: ReadonlyArray<Pick<Question, 'n' | 'suggested'>>): { answers: Record<number, string>; accepted: number[] } {
  const answers: Record<number, string> = {};
  for (const q of questions) if (!q.suggested) answers[q.n] = 'accept';
  return { answers, accepted: questions.filter(q => q.suggested).map(q => q.n) };
}

/** A recorded way on that asks for auto-accept (answering the questions): the page answers the waiting ones instead. */
export const answersQuestions = (auto: { env?: Record<string, string> }): boolean => auto.env?.SDLC_AUTO_ACCEPT === '1';
