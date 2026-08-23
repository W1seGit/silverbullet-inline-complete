# AI Inline Complete for SilverBullet

A standalone SilverBullet plug that suggests short AI continuations while you write. It calls providers directly from SilverBullet: there is no chat plug and no separate backend.

## Install

Build from source:

```sh
npm install
npm run build
```

Copy `dist/ai-inline-complete.plug.js` into the `Library` folder of your SilverBullet space, then run **SilverBullet: Reload**. A published GitHub release can be installed by importing that same plug file URL into `Library`.

## Configure

Add this to your `CONFIG` page:

```yaml
aiInlineComplete:
  enabled: true
  provider: openai
  model: gpt-4.1-mini
  apiKey: sk-...
  delay: 800
  maxTokens: 48
  contextCharacters: 6000
```

For an OpenAI-compatible local server, use `provider: openai`, any model ID exposed by that server, and override the URL:

```yaml
aiInlineComplete:
  enabled: true
  provider: openai
  model: qwen3.8-27b
  apiKey: local
  baseUrl: http://localhost:1234/v1
  delay: 800
  maxTokens: 48
```

Pi's built-in catalog provides OpenAI, Anthropic, Google, Mistral, Groq, Cerebras, DeepSeek, xAI, OpenRouter, Together, Hugging Face, Moonshot, Qwen, and many other providers. Set `provider`, `model`, and the provider's `apiKey`. Providers requiring Node-only credentials (Amazon Bedrock) or an OAuth login flow (such as GitHub Copilot and OpenAI Codex) cannot authenticate inside a browser-only SilverBullet plug. API-key providers and OpenAI-compatible HTTP endpoints work without a backend.

> SilverBullet stores `CONFIG` in your space. A backend-free browser plug must be able to read the API key, so do not sync a secret-bearing CONFIG page to people you do not trust. Prefer a restricted provider key or a local endpoint.

## Use

After you pause typing, the plug requests a short continuation and opens SilverBullet's native completion UI.

- `Tab` accepts the suggestion. If none is open, Tab behaves normally.
- `Escape` dismisses it through SilverBullet's native completion handling.
- Continuing to type cancels the stale request and schedules another.
- `Ctrl-Alt-Space` triggers a completion immediately.

Commands are also available from the command palette:

- **AI Inline Completion: Toggle**
- **AI Inline Completion: Trigger**
- **AI Inline Completion: Accept**
- **AI Inline Completion: Dismiss**

The toggle is session-local; `CONFIG` remains the default after a reload.

## SilverBullet limitation

SilverBullet 2.10 plug workers can provide native CodeMirror completion entries, but cannot register an editor decoration. Therefore this plug uses the native completion UI rather than faded GitHub-Copilot-style ghost text. Supporting true ghost text without patching SilverBullet requires SilverBullet to expose a decoration/inline-completion hook to plugs.
