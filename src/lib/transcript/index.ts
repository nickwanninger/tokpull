import { native, type SessionFile } from "@/lib/native";
import { antigravityTranscript } from "./antigravity";
import { claudeTranscript } from "./claude";
import { codexTranscript } from "./codex";
import { piTranscript } from "./pi";
import type { SourceText, Transcript } from "./types";

export type { Block, Transcript, Turn, Usage } from "./types";
export { hitRate } from "./parse";

const ADAPTERS: Record<string, (files: SourceText[]) => Transcript> = {
  antigravity: antigravityTranscript,
  claude: claudeTranscript,
  codex: codexTranscript,
  pi: piTranscript,
};

/** Harnesses whose collected files hold the conversation. OpenCode and Hermes exports hold usage only. */
export const hasTranscript = (harness: string) => harness in ADAPTERS;

export interface LoadedTranscript extends Transcript {
  files: SessionFile[];
}

/** Read the files of one session and convert them. The bytes are not kept. */
export async function loadTranscript(harness: string, sources: string[], id: string): Promise<LoadedTranscript> {
  const adapter = ADAPTERS[harness];
  if (!adapter) throw new Error(`${harness} files do not contain the conversation.`);
  const files = await native.sessionFiles(sources, id);
  if (!files.length) throw new Error("No collected file has this session ID.");
  const decoder = new TextDecoder();
  const texts = await Promise.all(
    files.map(async (f) => ({ path: `${f.source}/${f.path}`, text: decoder.decode(await native.readSessionFile(f.source, f.path)) })),
  );
  return { ...adapter(texts), files };
}
