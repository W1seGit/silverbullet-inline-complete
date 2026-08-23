export type InlineCompleteConfig = {
  enabled: boolean;
  provider: string;
  model: string;
  apiKey?: string;
  baseUrl?: string;
  delay: number;
  maxTokens: number;
  contextCharacters: number;
  minPrefixCharacters: number;
  temperature: number;
};

export const defaults: InlineCompleteConfig = {
  enabled: true,
  provider: "openai",
  model: "gpt-4.1-mini",
  delay: 800,
  maxTokens: 48,
  contextCharacters: 6000,
  minPrefixCharacters: 12,
  temperature: 0.2,
};

export function normalizeConfig(value: unknown): InlineCompleteConfig {
  const raw = value && typeof value === "object" ? value as Record<string, unknown> : {};
  return {
    enabled: raw.enabled !== false,
    provider: text(raw.provider, defaults.provider),
    model: text(raw.model, defaults.model),
    apiKey: optionalText(raw.apiKey),
    baseUrl: optionalText(raw.baseUrl ?? raw.endpoint),
    delay: bounded(raw.delay, defaults.delay, 100, 10_000),
    maxTokens: bounded(raw.maxTokens, defaults.maxTokens, 1, 512),
    contextCharacters: bounded(raw.contextCharacters, defaults.contextCharacters, 200, 50_000),
    minPrefixCharacters: bounded(raw.minPrefixCharacters, defaults.minPrefixCharacters, 0, 1_000),
    temperature: bounded(raw.temperature, defaults.temperature, 0, 2),
  };
}

function text(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function optionalText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function bounded(value: unknown, fallback: number, min: number, max: number): number {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
}
