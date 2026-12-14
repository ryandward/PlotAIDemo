import { expect, test } from "vitest";
import { followAfterScroll } from "./followLog";

test("the log follows new output until the reader scrolls up, and resumes at the end", () => {
  const viewport = 600;

  // The log was moved to its end at 400 of a 1000 px transcript. Before that
  // scroll's event is delivered, a new block makes the transcript 1200 px.
  // The event now reports a position 200 px short of the end, and the log
  // must not take that for the reader leaving.
  expect(followAfterScroll(true, 400, { top: 400, height: 1200, viewport })).toBe(true);

  // The reader scrolls up to re-read. Following stops.
  expect(followAfterScroll(true, 600, { top: 340, height: 1200, viewport })).toBe(false);

  // More output arrives and the reader scrolls part of the way back down.
  // They have not reached the end, so the log still leaves them where they are.
  expect(followAfterScroll(false, 340, { top: 500, height: 1500, viewport })).toBe(false);

  // The reader reaches the end. Following resumes.
  expect(followAfterScroll(false, 500, { top: 890, height: 1500, viewport })).toBe(true);
});
