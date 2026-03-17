interface AiRequestOptions {
  endpoint: string;
  apiKey?: string;
}

export function friendlyAiApiError(status: number, body: string): string {
  try {
    const parsed = JSON.parse(body);
    const msg: string = parsed?.error?.message ?? parsed?.message ?? "";
    if (msg) return msg;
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

  const response = await fetch(options.endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(friendlyAiApiError(response.status, errText));
  }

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