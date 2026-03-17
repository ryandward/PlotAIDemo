interface AiRequestOptions {
  endpoint: string;
  apiKey?: string;
}

import { clearAiError, reportAiError } from "./aiErrorStore";

function normalizeProviderMessage(msg: string, status: number): string {
  const lower = msg.toLowerCase();

  if (lower.includes("x-api-key") && lower.includes("required")) {
    return "No API key configured. Set ANTHROPIC_API_KEY on the server or provide a key in the app.";
  }
  if (lower.includes("authentication") || lower.includes("api key") || status === 401) {
    return "API key is invalid or missing.";
  }

  return msg;
}

export function friendlyAiApiError(status: number, body: string): string {
  try {
    const parsed = JSON.parse(body);
    const msg: string = parsed?.error?.message ?? parsed?.message ?? "";
    if (msg) return normalizeProviderMessage(msg, status);
  } catch {
    // Not JSON — fall through
  }

  if (status === 401) return "API key is invalid or missing.";
  if (status === 429) return "Rate-limited — please wait a moment and try again.";
  if (status >= 500) return "AI provider is temporarily unavailable. Please try again shortly.";
  return `API error (${status}): ${body.slice(0, 200)}`;
}

export async function postAiMessage(
  payload: Record<string, unknown>,
  options: AiRequestOptions,
): Promise<Response> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  // TODO: Generalize auth/header injection with provider adapters (Anthropic, OpenAI, etc.)
  // rather than hardcoding one provider's header key.
  if (options.apiKey) headers["x-anthropic-key"] = options.apiKey;

  let response: Response;
  try {
    response = await fetch(options.endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    });
  } catch {
    const message = "AI service is unreachable. Ensure the local backend is running on port 3000.";
    reportAiError(message);
    throw new Error(message);
  }

  if (!response.ok) {
    const errText = await response.text();
    const message = friendlyAiApiError(response.status, errText);
    reportAiError(message);
    throw new Error(message);
  }

  clearAiError();
  return response;
}

export async function streamAiText(
  response: Response,
  onDelta: (text: string) => void,
): Promise<string> {
  if (!response.body) {
    throw new Error("Missing response body from AI stream.");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let accumulated = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";

    for (const line of lines) {
      if (!line.startsWith("data: ")) continue;
      const data = line.slice(6);
      if (data === "[DONE]") continue;

      try {
        const event = JSON.parse(data);
        // TODO: Support provider-specific stream event schemas via pluggable parsers.
        // Current parser assumes Anthropic SSE shape: content_block_delta + delta.text.
        if (event.type !== "content_block_delta") continue;
        const chunk = event.delta?.text;
        if (typeof chunk !== "string" || !chunk) continue;

        accumulated += chunk;
        onDelta(accumulated);
      } catch {
        // Skip malformed chunks
      }
    }
  }

  if (!accumulated.trim()) {
    throw new Error("AI provider returned no text for this request.");
  }

  return accumulated;
}