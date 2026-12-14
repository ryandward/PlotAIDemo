/**
 * The request that reads an advisor reply and lists the work it names but did
 * not do. stopCheck.ts decides what the loop does with the list.
 */

import { jsonSchemaOutputFormat } from "@anthropic-ai/sdk/helpers/json-schema";
import { claude, keyHeaders } from "../aiClient";

const DEFERRED_SCHEMA = {
  type: "object",
  properties: {
    deferred: {
      type: "array",
      items: { type: "string" },
      description: "One short imperative phrase for each piece of unfinished work, or an empty array when there is none.",
    },
  },
  required: ["deferred"],
  additionalProperties: false,
} as const;

const REVIEW_INSTRUCTIONS = `You review the reply of a data-analysis assistant to decide whether it finished its work.

The assistant can run SQL and R against a dog epigenome dataset (gene expression, chromatin states, histone ChIP-seq quality metrics, super-enhancers and methylation across 11 tissues) and can draw figures from it. Any query, join, statistic, comparison or plot over that dataset is work it can do itself, straight away.

List each piece of work that the reply names as not done and that the assistant could do itself with those tools. These all count:
- a check it says it has not run ("I haven't tested whether ...")
- something it calls a next step, or says would be needed to support a claim it made
- something it says is worth checking or would confirm the result
- a promise or an offer to do more analysis on the same question ("I'll ...", "I can ...", "want me to ...?")

Leave these out:
- a question only the user can answer, such as which of several directions to take or which tissue they care about
- work the reply says the dataset cannot support, and anything outside the dataset, such as lab experiments or other studies
- a caveat about what the data can show, when no doable check is attached to it
- a new line of inquiry that goes beyond the question that was asked

Write each item as a short instruction naming the specific check, for example "Test whether colon TssWk segments overlap expressed genes". Return an empty list when the reply leaves nothing undone.`;

export interface ReviewInput {
  /** The model the session is using, so the review needs no access the session lacks. */
  model: string;
  /** What the reader asked. */
  question: string;
  /** The text of the reply that ended the turn. */
  reply: string;
  /** A key the reader typed into the app, if any. */
  apiKey: string | undefined;
}

/** Lists the work a reply names but leaves undone. Empty when the reply is finished. */
export async function findDeferredWork({ model, question, reply, apiKey }: ReviewInput): Promise<string[]> {
  const response = await claude.messages.parse(
    {
      model,
      // Thinking counts toward this, and at low effort there is little of it.
      max_tokens: 2000,
      output_config: { effort: "low", format: jsonSchemaOutputFormat(DEFERRED_SCHEMA) },
      system: REVIEW_INSTRUCTIONS,
      messages: [
        {
          role: "user",
          content: `<question>\n${question}\n</question>\n\n<reply>\n${reply}\n</reply>`,
        },
      ],
    },
    keyHeaders(apiKey),
  );
  // A refusal or a reply cut off by the token limit parses to nothing, and
  // nothing found means the turn ends as the advisor left it.
  return response.parsed_output?.deferred ?? [];
}
