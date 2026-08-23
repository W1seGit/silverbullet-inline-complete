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

const LOG_PREFIX = "[ai-inline-complete]";
console.info(LOG_PREFIX, "worker loaded", { version: "0.1.1" });

function log(event: string, detail?: Record<string, unknown>): void {
  if (detail) console.info(LOG_PREFIX, event, detail);
  else console.info(LOG_PREFIX, event);
}

function logError(event: string, error: unknown, detail?: Record<string, unknown>): void {
  console.error(LOG_PREFIX, event, {
    ...detail,
    error: message(error),
    stack: error instanceof Error ? error.stack : undefined,
  });
}

async function config() {
  const resolved = normalizeConfig(await syscall("config.get", "aiInlineComplete", {}));
  log("config loaded", {
    enabled: resolved.enabled,
    provider: resolved.provider,
    model: resolved.model,
    baseUrl: resolved.baseUrl ?? "provider default",
    hasApiKey: Boolean(resolved.apiKey),
    delay: resolved.delay,
    maxTokens: resolved.maxTokens,
    contextCharacters: resolved.contextCharacters,
    minPrefixCharacters: resolved.minPrefixCharacters,
  });
  return resolved;
}

export async function pageModified(): Promise<void> {
  const resolved = await config();
  if (!(sessionEnabled ?? resolved.enabled)) {
    log("page modified; completion disabled");
    return dismiss();
  }
  cached = undefined;
  controller?.abort();
  if (timer) clearTimeout(timer);
  const currentGeneration = ++generation;
  log("page modified; completion scheduled", { generation: currentGeneration, delay: resolved.delay });
  timer = setTimeout(() => void createSuggestion(currentGeneration, false), resolved.delay);
}

export async function trigger(): Promise<void> {
  log("manual trigger invoked");
  await syscall("editor.flashNotification", "AI completion: requesting suggestion…");
  if (timer) clearTimeout(timer);
  controller?.abort();
  cached = undefined;
  await createSuggestion(++generation, true);
}

async function createSuggestion(currentGeneration: number, notifyErrors: boolean): Promise<void> {
  const startedAt = Date.now();
  const resolved = await config();
  if (!(sessionEnabled ?? resolved.enabled)) {
    log("request skipped; completion disabled", { generation: currentGeneration });
    if (notifyErrors) await syscall("editor.flashNotification", "AI completion is disabled", "warning");
    return;
  }
  try {
    const [text, cursor, pageName] = await Promise.all([
      syscall("editor.getText") as Promise<string>,
      syscall("editor.getCursor") as Promise<number>,
      syscall("editor.getCurrentPage") as Promise<string>,
    ]);
    const before = text.slice(Math.max(0, cursor - resolved.contextCharacters), cursor);
    log("editor snapshot captured", {
      generation: currentGeneration,
      pageName,
      cursor,
      documentCharacters: text.length,
      prefixCharacters: before.length,
      explicit: notifyErrors,
    });
    if (!notifyErrors && before.trim().length < resolved.minPrefixCharacters) {
      log("automatic request skipped; prefix too short", {
        generation: currentGeneration,
        actual: before.trim().length,
        required: resolved.minPrefixCharacters,
      });
      return;
    }
    const after = text.slice(cursor, cursor + Math.floor(resolved.contextCharacters / 3));
    const snapshot = text.slice(0, cursor);
    controller = new AbortController();
    log("model request started", {
      generation: currentGeneration,
      provider: resolved.provider,
      model: resolved.model,
    });
    const suggestion = await generateCompletion({ before, after, pageName }, resolved, controller.signal);
    log("model request completed", {
      generation: currentGeneration,
      elapsedMs: Date.now() - startedAt,
      suggestionCharacters: suggestion.length,
    });
    if (!suggestion) {
      log("empty suggestion ignored", { generation: currentGeneration });
      if (notifyErrors) await syscall("editor.flashNotification", "AI completion returned no text", "warning");
      return;
    }
    if (currentGeneration !== generation) {
      log("suggestion discarded; generation is stale", { requestGeneration: currentGeneration, activeGeneration: generation });
      return;
    }
    const [latestText, latestCursor, latestPage] = await Promise.all([
      syscall("editor.getText") as Promise<string>,
      syscall("editor.getCursor") as Promise<number>,
      syscall("editor.getCurrentPage") as Promise<string>,
    ]);
    if (latestPage !== pageName || latestCursor !== cursor || latestText.slice(0, cursor) !== snapshot) {
      log("suggestion discarded; editor changed during request", {
        generation: currentGeneration,
        pageChanged: latestPage !== pageName,
        cursorChanged: latestCursor !== cursor,
        prefixChanged: latestText.slice(0, cursor) !== snapshot,
      });
      return;
    }
    cached = { pageName, cursor, prefix: before, text: suggestion };
    log("suggestion cached; opening native completion", {
      generation: currentGeneration,
      pageName,
      cursor,
      preview: suggestion.replace(/\s+/g, " ").slice(0, 80),
    });
    await syscall("editor.startCompletion");
    log("editor.startCompletion completed", { generation: currentGeneration });
    if (notifyErrors) await syscall("editor.flashNotification", "AI completion is ready — press Tab to accept");
  } catch (error) {
    if ((error as Error)?.name === "AbortError") {
      log("model request aborted", { generation: currentGeneration, elapsedMs: Date.now() - startedAt });
      return;
    }
    logError("completion failed", error, { generation: currentGeneration, elapsedMs: Date.now() - startedAt });
    if (notifyErrors) await syscall("editor.flashNotification", `AI completion failed: ${message(error)}`, "error");
  }
}

export async function complete(event: { pageName?: string; pos?: number; linePrefix?: string }): Promise<unknown> {
  log("editor:complete event received", {
    eventPageName: event?.pageName,
    eventPosition: event?.pos,
    hasCachedSuggestion: Boolean(cached),
  });
  if (!cached) return null;
  const pageName = event?.pageName ?? await syscall("editor.getCurrentPage");
  const cursor = Number(event?.pos ?? await syscall("editor.getCursor"));
  if (cached.pageName !== pageName || cached.cursor !== cursor) {
    log("cached suggestion did not match completion event", {
      cachedPageName: cached.pageName,
      eventPageName: pageName,
      cachedCursor: cached.cursor,
      eventCursor: cursor,
    });
    return null;
  }
  log("returning completion option", { pageName, cursor, characters: cached.text.length });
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
  log("accept command invoked", { hasCachedSuggestion: Boolean(cached) });
  if (await syscall("editor.acceptCompletion")) {
    cached = undefined;
    log("native completion accepted");
  } else {
    log("no native completion active; applying normal Tab behavior");
    await syscall("editor.indentMore");
  }
}

export async function dismiss(): Promise<void> {
  log("dismiss invoked", { hasCachedSuggestion: Boolean(cached) });
  generation++;
  cached = undefined;
  controller?.abort();
  if (timer) clearTimeout(timer);
  await syscall("editor.closeCompletion");
}

export async function toggle(): Promise<void> {
  const resolved = await config();
  sessionEnabled = !(sessionEnabled ?? resolved.enabled);
  log("toggle invoked", { sessionEnabled });
  if (!sessionEnabled) await dismiss();
  await syscall("editor.flashNotification", `AI inline completion ${sessionEnabled ? "enabled" : "disabled"}`);
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
