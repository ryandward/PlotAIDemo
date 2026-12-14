import { expect, test } from "vitest";
import { MAX_FOLLOW_UPS, decideTurnEnd } from "./stopCheck";

test("a turn that leaves named work undone is sent back, a bounded number of times", () => {
  const deferred = ["Test whether colon TssWk segments overlap expressed genes"];

  // Nothing left undone: the turn ends.
  expect(decideTurnEnd([], 0)).toEqual({ action: "finish" });
  expect(decideTurnEnd(["  "], 0)).toEqual({ action: "finish" });

  // Work left undone: the advisor is sent back, and told exactly what it skipped.
  const first = decideTurnEnd(deferred, 0);
  expect(first.action).toBe("continue");
  if (first.action !== "continue") return;
  expect(first.message).toContain("- Test whether colon TssWk segments overlap expressed genes");
  expect(first.note).toContain(deferred[0]);

  // Every follow-up is more paid requests, so the harness stops sending the
  // advisor back after the limit even if its replies never stop naming work.
  let used = 0;
  while (decideTurnEnd(deferred, used).action === "continue") used++;
  expect(used).toBe(MAX_FOLLOW_UPS);
});
