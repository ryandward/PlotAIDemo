/**
 * Every Claude model ID the app sends lives here, so a retirement is a one-file change.
 * Retirement schedule (at least 60 days' notice):
 * https://platform.claude.com/docs/en/about-claude/model-deprecations
 */

export const AGENT_MODEL_OPTIONS = ["claude-sonnet-5-5", "claude-opus-5-5"] as const;
export type AgentModel = (typeof AGENT_MODEL_OPTIONS)[number];
export const DEFAULT_AGENT_MODEL: AgentModel = "claude-sonnet-5-5";

export const NARRATION_MODEL = "claude-sonnet-5-5";
