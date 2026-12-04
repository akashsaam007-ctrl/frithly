import { describe, expect, it } from 'vitest';
import { LEFT } from './jobs/poll';
describe('left-the-company replies', () => {
  it('catches the usual auto-replies', () => {
    for (const t of ['Dana Ruiz is no longer with Halden Freight. Please contact ops@halden.com.', 'I have left the company as of 1 December.', 'Dana no longer works at Halden.', 'This person has now left the organisation.']) expect(LEFT.test(t)).toBe(true);
  });
  it('ignores ordinary replies', () => {
    for (const t of ['Dana has left you a message', 'I left the office early, back Monday', 'Thanks, no longer needed', 'Happy to chat next week']) expect(LEFT.test(t)).toBe(false);
  });
});
