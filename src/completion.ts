import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { contentText, type Api, type Context, type Model } from "@earendil-works/pi-ai";
import type { InlineCompleteConfig } from "./config.js";

export type CompletionRequest = {
  before: string;
  after: string;
  pageName: string;
};

export async function generateCompletion(
  request: CompletionRequest,
  config: InlineCompleteConfig,
  signal?: AbortSignal,
): Promise<string> {
  const models = builtinModels();
  let found = models.getModel(config.provider, config.model);
  if (!found && config.baseUrl && config.provider === "openai") {
    const template = models.getModels("openai").find((item) => item.api === "openai-completions");
    if (template) found = { ...template, id: config.model, name: config.model };
  }
  if (!found) {
    const hint = config.baseUrl
      ? " For an arbitrary OpenAI-compatible model, set provider: openai."
      : " Set baseUrl for a custom OpenAI-compatible endpoint.";
    throw new Error(`Unknown Pi model ${config.provider}/${config.model}.${hint}`);
  }

  const model: Model<Api> = config.baseUrl ? { ...found, baseUrl: config.baseUrl } : found;
  const context: Context = {
    systemPrompt: [
      "Continue the user's Markdown at the cursor.",
      "Return only the exact text to insert: no quotes, explanation, or Markdown fence.",
      "Prefer a short natural continuation. Do not repeat text before the cursor.",
      "If no useful continuation is clear, return an empty response.",
    ].join(" "),
    messages: [{
      role: "user",
      content: `Page: ${request.pageName}\n\n<before>\n${request.before}\n</before>\n<cursor/>\n<after>\n${request.after}\n</after>`,
      timestamp: Date.now(),
    }],
  };
  const response = await models.complete(model, context, {
    apiKey: config.apiKey,
    maxTokens: config.maxTokens,
    temperature: config.temperature,
    signal,
  });
  const rawText = contentText(response.content);
  console.info("[ai-inline-complete]", "raw model response", {
    stopReason: response.stopReason,
    errorMessage: response.errorMessage,
    rawTextCharacters: rawText.length,
    contentTypes: response.content.map((item) => typeof item === "string" ? "text" : item.type),
    usage: response.usage,
  });
  if (response.stopReason === "error") {
    throw new Error(response.errorMessage || "The model provider returned an unspecified error");
  }
  return sanitizeCompletion(rawText, request.before);
}

export function sanitizeCompletion(value: string, before: string): string {
  let result = value.replace(/^```(?:markdown)?\s*/i, "").replace(/\s*```$/, "");
  const tail = before.slice(-Math.min(before.length, 200));
  for (let size = Math.min(tail.length, result.length); size >= 4; size--) {
    if (result.startsWith(tail.slice(-size))) {
      result = result.slice(size);
      break;
    }
  }
  return result.replace(/^<cursor\/>/i, "").replace(/\r\n/g, "\n");
}
