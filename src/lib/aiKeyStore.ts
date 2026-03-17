let sharedAiApiKey = "";

export function getSharedAiApiKey(): string {
  return sharedAiApiKey;
}

export function setSharedAiApiKey(key: string) {
  sharedAiApiKey = key;
}

export function clearSharedAiApiKey() {
  sharedAiApiKey = "";
}