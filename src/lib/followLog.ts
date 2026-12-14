/**
 * Whether a scrolling log keeps following new output.
 *
 * A log that always jumps to its end makes re-reading impossible while output
 * is still arriving, and a log that never does hides the newest output below
 * the fold. So it follows only while the reader is at the end: scrolling
 * towards the start stops it, and reaching the end again resumes it.
 */

/** How close to the end, in CSS pixels, still counts as reading the end. */
export const FOLLOW_SLACK_PX = 24;

export interface ScrollReading {
  /** scrollTop */
  top: number;
  /** scrollHeight */
  height: number;
  /** clientHeight */
  viewport: number;
}

/**
 * Decides, from one scroll event, whether the log is still following.
 *
 * A scroll event does not say who moved the log. The browser lowers
 * scrollTop itself when content shrinks (an approval row is removed) and the
 * event arrives a frame later, by which time new output may have made the
 * log longer again, so the event can show a log that moved towards the start
 * and is short of the end although nobody touched it. Only a move towards
 * the start made while the reader was scrolling that way stops the following.
 */
export function followAfterScroll(following: boolean, previousTop: number, now: ScrollReading, readerScrollingUp: boolean): boolean {
  const atEnd = now.height - now.top - now.viewport <= FOLLOW_SLACK_PX;
  if (atEnd) return true;
  if (readerScrollingUp && now.top < previousTop) return false;
  return following;
}

/** How long after an upward wheel, key, touch or scrollbar press the scrolling it causes is still the reader's. */
export const READER_SCROLL_WINDOW_MS = 1000;

/** The keys that scroll a log towards its start. */
export const SCROLL_UP_KEYS: ReadonlySet<string> = new Set(["ArrowUp", "PageUp", "Home"]);
