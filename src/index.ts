import { normalizeConfig } from "./config.js";
import { generateCompletion } from "./completion.js";

declare const syscall: (name: string, ...args: unknown[]) => Promise<any>;

type CachedSuggestion = {
  pageName: string;
  cursor: number;
  prefix: string;
  text: string;
};

let cached: CachedSuggestion | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let controller: AbortController | undefined;
let generation = 0;
let sessionEnabled: boolean | undefined;

async function config() {
  return normalizeConfig(await syscall("config.get", "aiInlineComplete", {}));
}

export async function pageModified(): Promise<void> {
  const resolved = await config();
  if (!(sessionEnabled ?? resolved.enabled)) return dismiss();
  cached = undefined;
  controller?.abort();
  if (timer) clearTimeout(timer);
  const currentGeneration = ++generation;
  timer = setTimeout(() => void createSuggestion(currentGeneration, false), resolved.delay);
}

export async function trigger(): Promise<void> {
  if (timer) clearTimeout(timer);
  controller?.abort();
  cached = undefined;
  await createSuggestion(++generation, true);
}

async function createSuggestion(currentGeneration: number, notifyErrors: boolean): Promise<void> {
  const resolved = await config();
  if (!(sessionEnabled ?? resolved.enabled)) return;
  try {
    const [text, cursor, pageName] = await Promise.all([
      syscall("editor.getText") as Promise<string>,
      syscall("editor.getCursor") as Promise<number>,
      syscall("editor.getCurrentPage") as Promise<string>,
    ]);
    const before = text.slice(Math.max(0, cursor - resolved.contextCharacters), cursor);
    if (!notifyErrors && before.trim().length < resolved.minPrefixCharacters) return;
    const after = text.slice(cursor, cursor + Math.floor(resolved.contextCharacters / 3));
    const snapshot = text.slice(0, cursor);
    controller = new AbortController();
    const suggestion = await generateCompletion({ before, after, pageName }, resolved, controller.signal);
    if (!suggestion || currentGeneration !== generation) return;
    const [latestText, latestCursor, latestPage] = await Promise.all([
      syscall("editor.getText") as Promise<string>,
      syscall("editor.getCursor") as Promise<number>,
      syscall("editor.getCurrentPage") as Promise<string>,
    ]);
    if (latestPage !== pageName || latestCursor !== cursor || latestText.slice(0, cursor) !== snapshot) return;
    cached = { pageName, cursor, prefix: before, text: suggestion };
    await syscall("editor.startCompletion");
  } catch (error) {
    if ((error as Error)?.name === "AbortError") return;
    console.warn("AI inline completion failed", error);
    if (notifyErrors) await syscall("editor.flashNotification", `AI completion failed: ${message(error)}`, "error");
  }
}

export async function complete(event: { pageName?: string; pos?: number; linePrefix?: string }): Promise<unknown> {
  if (!cached) return null;
  const pageName = event?.pageName ?? await syscall("editor.getCurrentPage");
  const cursor = Number(event?.pos ?? await syscall("editor.getCursor"));
  if (cached.pageName !== pageName || cached.cursor !== cursor) return null;
  return {
    from: cursor,
    options: [{
      label: cached.text.replace(/\n/g, " ↵ ").slice(0, 100),
      detail: "AI continuation",
      apply: cached.text,
      boost: 100,
    }],
  };
}

export async function accept(): Promise<void> {
  if (await syscall("editor.acceptCompletion")) cached = undefined;
  else await syscall("editor.indentMore");
}

export async function dismiss(): Promise<void> {
  generation++;
  cached = undefined;
  controller?.abort();
  if (timer) clearTimeout(timer);
  await syscall("editor.closeCompletion");
}

export async function toggle(): Promise<void> {
  const resolved = await config();
  sessionEnabled = !(sessionEnabled ?? resolved.enabled);
  if (!sessionEnabled) await dismiss();
  await syscall("editor.flashNotification", `AI inline completion ${sessionEnabled ? "enabled" : "disabled"}`);
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
