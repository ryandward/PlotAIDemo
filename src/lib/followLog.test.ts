import { expect, test } from "vitest";
import { followAfterScroll } from "./followLog";

test("only the reader scrolling up stops the log following, and reaching the end resumes it", () => {
  const viewport = 600;

  // The log was moved to its end at 400 of a 1000 px transcript. Before that
  // scroll's event is delivered, a new block makes the transcript 1200 px.
  // The event reports a position 200 px short of the end, and nobody scrolled.
  expect(followAfterScroll(true, 400, { top: 400, height: 1200, viewport }, false)).toBe(true);

  // The reader approves a query. Its approval row is removed, the browser
  // lowers scrollTop to the new end, and the result arrives before that
  // scroll's event does. The event shows a move towards the start that ends
  // short of the end, and it still is not the reader leaving.
  expect(followAfterScroll(true, 600, { top: 552, height: 1400, viewport }, false)).toBe(true);

  // The reader scrolls up to re-read. Following stops.
  expect(followAfterScroll(true, 600, { top: 340, height: 1200, viewport }, true)).toBe(false);

  // More output arrives and the reader scrolls part of the way back down.
  // They have not reached the end, so the log leaves them where they are.
  expect(followAfterScroll(false, 340, { top: 500, height: 1500, viewport }, false)).toBe(false);

  // The reader reaches the end. Following resumes.
  expect(followAfterScroll(false, 500, { top: 890, height: 1500, viewport }, false)).toBe(true);
});
