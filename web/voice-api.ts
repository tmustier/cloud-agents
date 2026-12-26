import { call } from "./api.ts";

export async function transcribe(file: File, signal: AbortSignal): Promise<string> {
  const result = await call("/voice/transcribe", { method: "POST", body: file, signal });
  return result.text();
}
