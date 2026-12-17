import { normalizeGatewaySpec } from './ai-gateway.js';
// The models the console offers. Only these can be chosen, so a mistyped ID
// or an unexpectedly expensive model cannot reach production by accident.
// Edit this list to offer others; a deployment can add more without a code
// change through CONSOLE_EXTRA_MODELS (comma-separated, same `upstream:model` form).

export interface ModelChoice {
  /** Provider-prefixed model ID. */
  model: string;
  label: string;
  note?: string;
}

export const CONSOLE_MODEL_CHOICES: ModelChoice[] = [
  { model: 'deepseek:deepseek-flash', label: 'DeepSeek Flash', note: 'DeepSeek 直连，默认' },
  { model: 'deepseek:deepseek-v4-pro', label: 'DeepSeek V4 Pro', note: 'DeepSeek 直连' },
  { model: 'gateway:deepseek/deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash', note: 'AI Gateway' },
  { model: 'gateway:moonshotai/kimi-k3.1-pro', label: 'Kimi K3.1 Pro', note: 'AI Gateway' },
  { model: 'gateway:zai/glm-5.4', label: 'GLM-5.4', note: 'AI Gateway' },
  { model: 'gateway:anthropic/claude-opus-5.5', label: 'Claude Opus 5.5', note: 'AI Gateway' },
  { model: 'gateway:google/gemini-4-carbon', label: 'Gemini 4 Carbon', note: 'AI Gateway' },
  { model: 'gateway:openai/gpt-6.2-sol', label: 'GPT-6.2 Sol', note: 'AI Gateway' },
  { model: 'gateway:openai/gpt-6.3-astra', label: 'GPT-6.3 Astra', note: 'AI Gateway' },
];

/** The offered models: the list above and any the deployment adds. */
export function modelChoices(env: Record<string, string | undefined> = process.env): ModelChoice[] {
  const extra = (env.CONSOLE_EXTRA_MODELS ?? '').split(',').map(item => normalizeGatewaySpec(item.trim()))
    .filter(model => /^(gateway|deepseek):\S+$/.test(model) && !CONSOLE_MODEL_CHOICES.some(choice => choice.model === model))
    .map(model => ({ model, label: model.replace(/^[^:]+:/, ''), note: 'CONSOLE_EXTRA_MODELS' }));
  return [...CONSOLE_MODEL_CHOICES, ...extra];
}

// These AI Gateway models accept images as input and return text.
export const AI_GATEWAY_VISION_CHOICES: readonly ModelChoice[] = [
  { model: 'gateway:openai/gpt-6.2-sol', label: 'GPT-6.2 Sol', note: 'OpenAI' },
  { model: 'gateway:alibaba/qwen4-max', label: 'Qwen4 Max', note: 'Qwen' },
  { model: 'gateway:google/gemini-3.8-flash', label: 'Gemini 3.8 Flash', note: 'Google' },
  { model: 'gateway:google/gemini-4-carbon', label: 'Gemini 4 Carbon', note: 'Google' },
  { model: 'gateway:anthropic/claude-haiku-5.5', label: 'Claude Haiku 5.5', note: 'Anthropic' },
  { model: 'gateway:anthropic/claude-opus-5.5', label: 'Claude Opus 5.5', note: 'Anthropic' },
  { model: 'gateway:moonshotai/kimi-k3.1-pro', label: 'Kimi K3.1 Pro', note: 'Moonshot AI' },
  { model: 'gateway:zai/glm-5.3-flash', label: 'GLM 5.3 Flash', note: 'Z.ai' },
];
