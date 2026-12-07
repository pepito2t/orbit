import type { ProviderKind } from "../bindings";

export interface AiPreset {
  id: string;
  label: string;
  kind: ProviderKind;
  base_url: string;
  model: string;
  needsKey: boolean;
  /** Where to create an API key. */
  keyUrl?: string;
  /** Tile colour in Apps. */
  color: string;
}

/** Providers Orbit knows how to reach; anything else that speaks the OpenAI API works as « Autre ». */
export const AI_PRESETS: AiPreset[] = [
  {
    id: "claude",
    label: "Claude (Anthropic)",
    kind: "anthropic",
    base_url: "https://api.anthropic.com",
    model: "claude-opus-5-5",
    needsKey: true,
    keyUrl: "https://console.anthropic.com/settings/keys",
    color: "#d97757",
  },
  {
    id: "chatgpt",
    label: "ChatGPT (OpenAI)",
    kind: "open_ai",
    base_url: "https://api.openai.com/v1",
    model: "",
    needsKey: true,
    keyUrl: "https://platform.openai.com/api-keys",
    color: "#10a37f",
  },
  {
    id: "gemini",
    label: "Gemini (Google)",
    kind: "open_ai",
    base_url: "https://generativelanguage.googleapis.com/v1beta/openai",
    model: "",
    needsKey: true,
    keyUrl: "https://aistudio.google.com/apikey",
    color: "#4285f4",
  },
  {
    id: "mistral",
    label: "Mistral",
    kind: "open_ai",
    base_url: "https://api.mistral.ai/v1",
    model: "",
    needsKey: true,
    keyUrl: "https://console.mistral.ai/api-keys",
    color: "#fa520f",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    kind: "open_ai",
    base_url: "https://openrouter.ai/api/v1",
    model: "",
    needsKey: true,
    keyUrl: "https://openrouter.ai/keys",
    color: "#6566f1",
  },
  {
    id: "groq",
    label: "Groq",
    kind: "open_ai",
    base_url: "https://api.groq.com/openai/v1",
    model: "",
    needsKey: true,
    keyUrl: "https://console.groq.com/keys",
    color: "#f55036",
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    kind: "open_ai",
    base_url: "https://api.deepseek.com/v1",
    model: "",
    needsKey: true,
    keyUrl: "https://platform.deepseek.com/api_keys",
    color: "#4d6bfe",
  },
  {
    id: "xai",
    label: "Grok (xAI)",
    kind: "open_ai",
    base_url: "https://api.x.ai/v1",
    model: "",
    needsKey: true,
    keyUrl: "https://console.x.ai",
    color: "#2b2b2b",
  },
  {
    id: "opencode",
    label: "OpenCode Zen",
    kind: "open_ai",
    base_url: "https://opencode.ai/zen/v1",
    model: "",
    needsKey: true,
    color: "#3b3b3b",
  },
  {
    id: "ollama",
    label: "Ollama (local)",
    kind: "open_ai",
    base_url: "http://localhost:11434/v1",
    model: "",
    needsKey: false,
    keyUrl: "https://ollama.com/download",
    color: "#1f1f1f",
  },
  {
    id: "lmstudio",
    label: "LM Studio (local)",
    kind: "open_ai",
    base_url: "http://localhost:1234/v1",
    model: "",
    needsKey: false,
    keyUrl: "https://lmstudio.ai",
    color: "#4338ca",
  },
  {
    id: "custom",
    label: "Autre (compatible OpenAI)",
    kind: "open_ai",
    base_url: "",
    model: "",
    needsKey: true,
    color: "#6b7280",
  },
];

/** The preset a saved provider was made from, by its address. */
export function presetOf(baseUrl: string): AiPreset | undefined {
  const normalized = baseUrl.trim().replace(/\/+$/, "");
  return AI_PRESETS.find((preset) => preset.base_url !== "" && preset.base_url === normalized);
}
