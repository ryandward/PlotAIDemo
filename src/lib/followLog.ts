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
 * "Not at the end" alone cannot stop it. A scroll event is delivered a frame
 * after the scroll it reports, and the content may have grown in between, so
 * a log that has just been moved to its end can be read as short of it. Only
 * a move towards the start is the reader's doing.
 */
export function followAfterScroll(following: boolean, previousTop: number, now: ScrollReading): boolean {
  const atEnd = now.height - now.top - now.viewport <= FOLLOW_SLACK_PX;
  if (atEnd) return true;
  if (now.top < previousTop) return false;
  return following;
}
