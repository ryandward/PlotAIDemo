# v1: make the figure the deliverable, and let the agent see it

Figures were second-class and blind: the agent was never shown what it drew, the illustrator could refuse a simple plot, a successful figure told the agent to move on, and the instructions asked for notes but never for a figure.

One hypothesis, several places:

- **The agent sees its figures.** A rendered R figure is fetched as a PNG and returned inside the tool result, with text asking the agent to look at it, say what it shows, and request it once more if it misses the finding or cannot be read. Before, the result was the sentence "Figure rendered successfully. Move on to a NEW biological question." (`handlers/request-figure.ts`, `webr.ts`, `useAnalystAgent.ts`)
- **Heatmaps return their values.** The heatmap is drawn in the browser, so no image exists to send; the tool result now carries the matrix it shows instead of "Describe what pattern you expect". (`handlers/show-heatmap.ts`)
- **The instructions ask for a figure.** A new "Show the data" section says an answer about the data ends with a figure carrying its main finding, and that notes are a private scratchpad and not output. The line telling the agent to save findings and schemas as notes is gone. (`prompts.ts`, `tools.ts`)
- **Summary tables may be plotted.** The figure instructions demanded raw per-observation rows, which ruled out one-row-per-tissue comparisons (coverage, peak counts). They now allow both. (`prompts.ts`)
- **The illustrator does not refuse simple plots.** It rejected anything "too simple for a figure" and demanded a multi-dimensional pattern. It now refuses only what cannot be drawn from the columns, and has a rule against titles and axis labels colliding. (`prompts.ts`)
- **The end-of-turn check asks for the figure.** The review that already lists work a reply left undone is told how many figures were drawn for the question, and when that is zero and the reply reports a result, it sends the agent back to draw it. Bounded by the existing two follow-ups per question. (`deferredWork.ts`, `useAnalystAgent.ts`)

Expected: `drew` and `delivered` rise, mostly on the click questions about summary tables; `notes` falls; cost per question rises somewhat (an image per figure in every later request, and more figure attempts). Mechanism indicators to read: `drew`, `figure_requests`, `follow_ups`.

Why no analyzer this round: the change was named by the user (plots instead of notes, and an agent that can see its images) and the four pilot runs, all from the train split, showed no figure on two of four and one note on every one.
