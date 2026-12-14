/**
 * The check that keeps the advisor from ending a turn on work it could do itself.
 *
 * The advisor is told to run a check it names instead of listing it as a next
 * step, but an instruction alone does not hold: a careful write-up ends with
 * what was not tested, and the model stops there. The reader then has to type
 * "continue" to get it. So the loop does not take a reply's ending on trust.
 * Each reply that ends a turn is read once by a second, cheap request that
 * lists the work it names but did not do (deferredWork.ts), and if there is
 * any the loop sends the advisor back to do it. This file holds the decision,
 * which is pure, so it can be tested without a model.
 */

/**
 * How many times one question may send the advisor back. Each follow-up is
 * more paid requests, and a write-up can always name one more thing, so the
 * loop is bounded by the harness and not by the model's own restraint.
 */
export const MAX_FOLLOW_UPS = 2;

export type TurnEnd =
  | { action: "finish" }
  | {
      action: "continue";
      /** What the advisor is sent, as the next user turn. */
      message: string;
      /** What the reader is shown, so the extra work does not appear from nowhere. */
      note: string;
    };

/** Decides whether a turn that the advisor ended is allowed to end. */
export function decideTurnEnd(deferred: readonly string[], followUpsUsed: number): TurnEnd {
  const items = deferred.map((item) => item.trim()).filter((item) => item !== "");
  if (items.length === 0 || followUpsUsed >= MAX_FOLLOW_UPS) return { action: "finish" };
  return {
    action: "continue",
    message:
      "(Automatic follow-up from the app. The user did not type this.)\n" +
      "Your reply ended the turn with work you named but did not do:\n" +
      items.map((item) => `- ${item}`).join("\n") +
      "\nDo it now with your tools, then give the finished answer. " +
      "If one of these cannot be done with this dataset, say why in a sentence instead.",
    note: `The advisor stopped before doing work it had named, so it was sent back to do it: ${items.join("; ")}.`,
  };
}

/** What the advisor is sent when its reply was cut off by the output limit. */
export const CUT_OFF_MESSAGE =
  "(Automatic follow-up from the app. The user did not type this.)\n" +
  "Your last reply was cut off by the output length limit. Continue from exactly where it stopped, without repeating what you already wrote.";
