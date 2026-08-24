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
  if (model.api === "openai-responses" && config.provider === "openai" && !config.baseUrl) {
    return generateOpenAICompletion(request, config, signal);
  }
  if (model.api === "openai-completions") {
    return generateOpenAICompatibleCompletion(request, config, model.baseUrl, signal);
  }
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

async function generateOpenAICompatibleCompletion(
  request: CompletionRequest,
  config: InlineCompleteConfig,
  baseUrl: string,
  signal?: AbortSignal,
): Promise<string> {
  if (!config.apiKey) throw new Error(`${config.provider} API key is not configured`);
  const endpoint = `${baseUrl.replace(/\/$/, "")}/chat/completions`;
  const makeRequest = async (maxTokens: number): Promise<Record<string, any>> => {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${config.apiKey}`,
        "content-type": "application/json",
        ...(config.provider === "openrouter" ? {
          "HTTP-Referer": "http://localhost/silverbullet-inline-complete",
          "X-Title": "SilverBullet Inline Complete",
        } : {}),
      },
      body: JSON.stringify({
        model: config.model,
        messages: [
          {
            role: "system",
            content: [
              "Continue the user's Markdown at the cursor.",
              "Return only the exact text to insert: no quotes, explanation, or Markdown fence.",
              "Prefer a short natural continuation. Do not repeat text before the cursor.",
              "If no useful continuation is clear, return an empty response.",
            ].join(" "),
          },
          {
            role: "user",
            content: `Page: ${request.pageName}\n\n<before>\n${request.before}\n</before>\n<cursor/>\n<after>\n${request.after}\n</after>`,
          },
        ],
        max_tokens: maxTokens,
        temperature: config.temperature,
        ...(config.provider === "openrouter" ? { reasoning: { enabled: false } } : {}),
      }),
      signal,
    });
    const payload = await response.json() as Record<string, any>;
    if (!response.ok) {
      const detail = payload?.error?.message || payload?.message || `HTTP ${response.status}`;
      throw new Error(`${config.provider} request failed: ${detail}`);
    }
    return payload;
  };

  let payload = await makeRequest(Math.max(config.maxTokens, 96));
  let rawText = chatCompletionText(payload);
  const firstFinishReason = payload?.choices?.[0]?.finish_reason;
  if (!rawText && firstFinishReason === "length") {
    console.info("[ai-inline-complete]", "retrying compatible response with larger output budget", {
      provider: config.provider,
      retryMaxOutputTokens: Math.max(config.maxTokens * 3, 256),
    });
    payload = await makeRequest(Math.max(config.maxTokens * 3, 256));
    rawText = chatCompletionText(payload);
  }
  console.info("[ai-inline-complete]", "raw compatible model response", {
    provider: config.provider,
    finishReason: payload?.choices?.[0]?.finish_reason,
    rawTextCharacters: rawText.length,
    hasReasoning: Boolean(payload?.choices?.[0]?.message?.reasoning),
    usage: payload.usage,
  });
  return sanitizeCompletion(rawText, request.before);
}

function chatCompletionText(payload: Record<string, any>): string {
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.filter((item: any) => item?.type === "text" && typeof item.text === "string")
      .map((item: any) => item.text)
      .join("");
  }
  return "";
}

async function generateOpenAICompletion(
  request: CompletionRequest,
  config: InlineCompleteConfig,
  signal?: AbortSignal,
): Promise<string> {
  if (!config.apiKey) throw new Error("OpenAI API key is not configured");
  const first = await requestOpenAICompletion(request, config, Math.max(config.maxTokens, 96), signal);
  let payload = first.payload;
  let rawText = openAIResponseText(payload);
  if (!rawText && payload.status === "incomplete" && payload.incomplete_details?.reason === "max_output_tokens") {
    console.info("[ai-inline-complete]", "retrying OpenAI response with larger output budget", {
      firstMaxOutputTokens: Math.max(config.maxTokens, 96),
      retryMaxOutputTokens: Math.max(config.maxTokens * 3, 256),
    });
    const retry = await requestOpenAICompletion(request, config, Math.max(config.maxTokens * 3, 256), signal);
    payload = retry.payload;
    rawText = openAIResponseText(payload);
  }
  console.info("[ai-inline-complete]", "raw OpenAI response", {
    status: payload.status,
    errorMessage: payload.error?.message,
    incompleteReason: payload.incomplete_details?.reason,
    rawTextCharacters: rawText.length,
    usage: payload.usage,
  });
  if (payload.status === "failed") {
    throw new Error(payload.error?.message || "OpenAI response failed");
  }
  return sanitizeCompletion(rawText, request.before);
}

async function requestOpenAICompletion(
  request: CompletionRequest,
  config: InlineCompleteConfig,
  maxOutputTokens: number,
  signal?: AbortSignal,
): Promise<{ payload: Record<string, any> }> {
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      authorization: `Bearer ${config.apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: config.model,
      instructions: [
        "Continue the user's Markdown at the cursor.",
        "Return only the exact text to insert: no quotes, explanation, or Markdown fence.",
        "Prefer a short natural continuation. Do not repeat text before the cursor.",
        "If no useful continuation is clear, return an empty response.",
      ].join(" "),
      input: `Page: ${request.pageName}\n\n<before>\n${request.before}\n</before>\n<cursor/>\n<after>\n${request.after}\n</after>`,
      max_output_tokens: maxOutputTokens,
      reasoning: { effort: "none" },
      text: { verbosity: "low" },
    }),
    signal,
  });
  const payload = await response.json() as Record<string, any>;
  if (!response.ok) {
    const detail = payload?.error?.message || payload?.message || `HTTP ${response.status}`;
    throw new Error(`OpenAI request failed: ${detail}`);
  }
  return { payload };
}

function openAIResponseText(payload: Record<string, any>): string {
  return typeof payload.output_text === "string"
    ? payload.output_text
    : Array.isArray(payload.output)
      ? payload.output.flatMap((item: any) => Array.isArray(item?.content) ? item.content : [])
        .filter((item: any) => item?.type === "output_text" && typeof item.text === "string")
        .map((item: any) => item.text)
        .join("")
      : "";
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
