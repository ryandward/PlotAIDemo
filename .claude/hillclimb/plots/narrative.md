# Plots delivered: where the climb stands

| round | change | test delivered | train delivered | drew (test) | answered (test) | notes per question (test) | figure errors (test) | $ per question (test) | spend |
|---|---|---|---|---|---|---|---|---|---|
| 0 | baseline | 0.31 (4 of 13) | 0.08 (1 of 12) | 0.46 | 0.69 | 0.69 | 0.00 | $0.75 | $27.93 |
| 1 | figures first, and the agent sees them | 0.92 (12 of 13) | 0.92 (11 of 12) | 1.00 | 1.00 | 0.00 | 0.08 | $0.58 (0.8x) | $43.36 |

Best so far: round 1. One pass at one repetition per round. Spend is cumulative and counts the ten baseline sessions that were voided.

## Recommended change

Ship round 1. It is one idea applied in several places: the figure is the deliverable and the agent can see it. A rendered R figure is returned to the agent as an image, a heatmap returns the values it shows, the instructions ask for a figure and call notes a private scratchpad, summary tables may be plotted directly, the illustrator no longer refuses simple plots, and the end-of-turn check sends the agent back when it reports a result without a figure. `v1/change.md` lists the files.

## Versus baseline

On the 13 held-out questions, "plot delivered" (a figure rendered, bears on the question, can be read, and shows the reply's main claim) went from 0.31 to 0.92. The paired difference is +0.62 with a 95% interval of about plus or minus 0.35: nine questions gained and one lost. Every question got at least one figure (0.46 before). Notes fell from 0.69 per question to none. The reply answered the question on all 13 (0.69 before). Cost per question fell from $0.75 to $0.58 and time from 120 s to 110 s, because sessions stopped flailing sooner. The train questions moved the same way (0.08 to 0.92), so the gain is not an artefact of the questions the change was designed around.

## Why trust this

The runner drives the built app in the production image, so the agent loop, illustrator and R renderer are the shipped ones. The judge is a different model from the agent and passed seven of seven known-answer checks (`eval/judge-check.mjs`), including a figure that contradicts its reply and a blank figure. Two round 1 figures were checked by eye against the judge's verdicts and both agreed, one of them a figure the judge failed as unreadable inside a run that passed on a later figure. The mechanism moved with the score: figures drawn went from 0.46 to 1.00 of questions and useful figures from 0.46 to 2.23 per question.

The interval is wide because this is 13 questions at one repetition. The direction is not in doubt; the size is.

The first baseline pass was invalid for ten sessions: the server switched its R worker off partway through and every figure after that failed. That was a production bug (three slow R jobs in total disabled R until the next deploy), fixed in `d3fbbab`. Those ten sessions were voided, kept in `baseline/errors.jsonl` with their cost, and re-run on the fixed server.

## What else was tried

Nothing: one round, as agreed. What the round 1 rows point at next, in the order I would try them:

1. `answered` reads only the last message. When the end-of-turn check sends the agent back, its last message can be a short addendum and the judge marks the session unanswered although the answer is one message up. Four train sessions look like this. The fix is in the grader (grade every message after the question), which needs the harness re-approved and both rounds re-graded from stored transcripts at no model cost.
2. The illustrator writes R without seeing the data and fails about one figure in eight. Letting the agent write its own ggplot, now that it sees the result, would remove a model call and that failure.
3. The agent draws 2.2 useful figures per question. One strong figure may be enough for click questions, and would cut cost further.
4. More questions and a second repetition would tighten the interval; one pass costs about $15 to $20.
