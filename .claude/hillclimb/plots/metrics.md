# What the metrics mean

Each run is one question sent to the agent through the built app, with every approval granted. The grade is read from what the run left behind. A vision judge (claude-opus-5-5) looks at the figures as images.

| metric | meaning |
|---|---|
| delivered | The headline. A figure rendered, it bears on the question, it can be read, and it shows the main claim of the reply. |
| drew | At least one figure rendered (an R figure or a heatmap). Counted from the run. |
| relevant | The judge found a figure that plots what the question asks about. |
| readable | The judge found a relevant figure a reader can take values off. |
| finding_visible | The main claim of the reply can be seen in a figure. |
| answered | The reply answers the question from results the agent obtained. A reply that mainly defers scores 0. Guardrail. |
| useful_figs | How many figures were both relevant and readable. |
| notes | How many times the agent wrote a note. Lower is better. |
| fig_errors | Figure attempts that failed: R errors and illustrator rejections. Lower is better. |

Cost is the tokens of every model call the app made for the question (agent, illustrator and stop check) at the model's list price, plus the judge.
