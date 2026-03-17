export interface AiErrorState {
  message: string;
  updatedAt: number;
}

type Listener = (state: AiErrorState) => void;

let state: AiErrorState = { message: "", updatedAt: 0 };
const listeners = new Set<Listener>();

function emit() {
  for (const listener of listeners) listener(state);
}

export function reportAiError(message: string) {
  state = { message, updatedAt: Date.now() };
  emit();
}

export function clearAiError() {
  if (!state.message) return;
  state = { message: "", updatedAt: Date.now() };
  emit();
}

export function getAiErrorState(): AiErrorState {
  return state;
}

export function subscribeAiError(listener: Listener): () => void {
  listeners.add(listener);
  listener(state);
  return () => listeners.delete(listener);
}