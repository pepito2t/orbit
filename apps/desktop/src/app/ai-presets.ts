import Atom from "lucide-solid/icons/atom";
import Server from "lucide-solid/icons/server";
import Sparkles from "lucide-solid/icons/sparkles";
import Zap from "lucide-solid/icons/zap";
import {
  type SimpleIcon,
  siClaude,
  siDeepseek,
  siGooglegemini,
  siLmstudio,
  siMistralai,
  siOllama,
  siOpencode,
  siOpenrouter,
} from "simple-icons";
import type { Component } from "solid-js";
import type { ProviderConfig, ProviderKind } from "../bindings";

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
  /** Real logo; absent when simple-icons doesn't carry the brand (OpenAI, Groq, xAI). */
  icon?: SimpleIcon;
  /** A generic symbol in the tile when there is no logo. */
  glyph?: Component<{ size?: number }>;
  /** What to do when the local server isn't running. */
  hint?: string;
}

/** Providers Orbit knows how to reach; anything else that speaks the OpenAI API works as "Other". */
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
    icon: siClaude,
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
    glyph: Sparkles,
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
    icon: siGooglegemini,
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
    icon: siMistralai,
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
    icon: siOpenrouter,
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
    glyph: Zap,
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
    icon: siDeepseek,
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
    glyph: Atom,
  },
  {
    id: "opencode",
    label: "OpenCode Zen",
    kind: "open_ai",
    base_url: "https://opencode.ai/zen/v1",
    model: "",
    needsKey: true,
    color: "#3b3b3b",
    icon: siOpencode,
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
    icon: siOllama,
    hint: "Open Ollama",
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
    icon: siLmstudio,
    hint: "Open LM Studio and turn on its local server",
  },
  {
    id: "custom",
    label: "Other (OpenAI-compatible)",
    kind: "open_ai",
    base_url: "",
    model: "",
    needsKey: true,
    color: "#6b7280",
    glyph: Server,
  },
];

/** The preset a saved provider was made from, by its address. */
export function presetOf(baseUrl: string): AiPreset | undefined {
  const normalized = baseUrl.trim().replace(/\/+$/, "");
  return AI_PRESETS.find((preset) => preset.base_url !== "" && preset.base_url === normalized);
}

/** The assistant through the Claude Code the user installed and signed in to: no key, no address. */
export const CLAUDE_CODE: AiPreset = {
  id: "claude-code",
  label: "Claude Code",
  kind: "claude_code",
  base_url: "",
  model: "",
  needsKey: false,
  color: "#d97757",
  icon: siClaude,
};

/** The preset a saved provider was made from: Claude Code by its kind, the others by address. */
export function lookOf(config: ProviderConfig): AiPreset | undefined {
  return config.kind === "claude_code" ? CLAUDE_CODE : presetOf(config.base_url);
}
