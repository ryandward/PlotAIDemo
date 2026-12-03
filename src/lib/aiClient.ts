import Anthropic from "@anthropic-ai/sdk";

/**
 * The one SDK client for the app. It talks to the server relay (server.js), which adds
 * the real API key, so the key here is a placeholder the relay never forwards. A key the
 * user typed into the app travels per request in x-anthropic-key (see keyHeaders).
 */
export const claude = new Anthropic({
  baseURL: `${window.location.origin}/api/claude`,
  apiKey: "set-by-relay",
  dangerouslyAllowBrowser: true,
});

/** Request options that hand a user-supplied key to the relay. */
export function keyHeaders(apiKey: string | undefined) {
  return { headers: apiKey ? { "x-anthropic-key": apiKey } : {} };
}

/** Turn an SDK error into a sentence for the UI. */
export function describeAiError(err: unknown): string {
  if (err instanceof Anthropic.APIConnectionError) {
    return "The AI service couldn't be reached. Check your network and try again.";
  }
  if (err instanceof Anthropic.AuthenticationError) return "API key is invalid or missing.";
  if (err instanceof Anthropic.RateLimitError) return "Rate-limited — please wait a moment and try again.";
  if (err instanceof Anthropic.InternalServerError) {
    return "AI provider is temporarily unavailable. Please try again shortly.";
  }
  if (err instanceof Anthropic.APIError) return err.apiMessage ?? `API error (${err.status})`;
  return err instanceof Error ? err.message : String(err);
}
