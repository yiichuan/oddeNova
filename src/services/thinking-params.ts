// Maps the user-facing Thinking level (see CONTEXT.md) to each provider's real
// request parameters. Providers differ sharply in what they can actually
// distinguish — see docs/superpowers/plans/2026-08-01-thinking-level-control.md
// and docs/superpowers/plans/2026-09-24-provider-model-catalog-refresh.md for
// the research these tables are based on. getSupportedThinkingLevels() below
// mirrors this collapsing so the UI only offers levels that produce a
// genuinely different request for the selected provider/model — models without
// an effort dial ([] from getSupportedThinkingLevels) don't show the control
// at all. The dial has three stops (轻=low / 中=medium / 高=high). Models with
// a direct mapping use these effort values; other models adapt them to their
// provider's available settings. There is
// deliberately no "off" level anywhere: thinking is always on.

import type { ThinkingLevel } from '../agent/loop';
import { THINKING_LEVELS as ALL_LEVELS } from './llm-config';
import type { ProviderType } from './llm-config';
import { DEFAULT_OFFICIAL_MODEL } from '../../shared/official-model';

export const ANTHROPIC_THINKING_BUDGET: Record<ThinkingLevel, number> = {
  low: 2000,
  medium: 10000,
  high: 60000,
};

// Several providers expose exactly three request-level effort values —
// low/high/max — which their backends then remap per-model server-side:
//   deepseek: deepseek-v4-pro collapses low->high, so low and medium end up
//     identical there; deepseek-flash keeps all three distinct.
//   kimi-k3: thinking is always on and reasoning_effort is the only dial.
//   glm-5.3: three documented intensities (low/high/max).
// xhigh is NOT a valid request value for any of them.
const LMH_EFFORT: Record<ThinkingLevel, string> = {
  low: 'low',
  medium: 'high',
  high: 'max',
};

// gpt-5.6-sol/terra/luna document a full low/medium/high/xhigh/max ladder;
// gpt-5.5 / gpt-5.4 / gpt-5.4-mini cap at xhigh. Which of those tops the dial's
// 'high' stop reaches is the only thing that differs between models here — all
// three stops stay distinct for every openai model.
const OPENAI_MAX_MODELS = new Set(['gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna']);
const OPENAI_XHIGH_MODELS = new Set(['gpt-5.5', 'gpt-5.4', 'gpt-5.4-mini']);

// Anthropic models that ship with adaptive thinking: their effort dial is
// output_config.effort (low/medium/max) instead of a token budget. haiku-4-5
// and unknown ids stay on the legacy extended-thinking budget path.
const ANTHROPIC_EFFORT: Record<ThinkingLevel, string> = {
  low: 'low',
  medium: 'medium',
  high: 'max',
};

type OpenRouterEffort = ThinkingLevel | 'xhigh';
type OpenRouterEfforts = Partial<Record<ThinkingLevel, OpenRouterEffort>> & { medium: OpenRouterEffort };

const OPENROUTER_STANDARD_EFFORTS = { low: 'low', medium: 'medium', high: 'high' } as const;

const OPENROUTER_EFFORTS = new Map<string, OpenRouterEfforts>([
  [DEFAULT_OFFICIAL_MODEL, { medium: 'high', high: 'xhigh' }],
  ['anthropic/claude-opus-5.5', OPENROUTER_STANDARD_EFFORTS],
  ['anthropic/claude-sonnet-5.5', OPENROUTER_STANDARD_EFFORTS],
  ['deepseek/deepseek-v4.1-flash-1017', OPENROUTER_STANDARD_EFFORTS],
  ['openai/gpt-6.2-sol', OPENROUTER_STANDARD_EFFORTS],
]);

export function isAnthropicAdaptiveModel(model: string): boolean {
  return (
    model.startsWith('claude-opus-4-8')
    || model.startsWith('claude-opus-5')
    || model.startsWith('claude-fable-5-1')
    || model.startsWith('claude-sonnet-5')
    || model.startsWith('claude-sonnet-4-6')
  );
}

export function resolveAnthropicThinkingParam(
  model: string,
  level: ThinkingLevel,
): { thinking: Record<string, unknown>; output_config?: { effort: string } } {
  if (isAnthropicAdaptiveModel(model)) {
    return {
      thinking: { type: 'adaptive' },
      output_config: { effort: ANTHROPIC_EFFORT[level] },
    };
  }
  return { thinking: { type: 'enabled', budget_tokens: ANTHROPIC_THINKING_BUDGET[level] } };
}

/** Extra body fields to merge into an OpenAI-protocol chat.completions.create() call. */
export function resolveOpenAIThinkingParams(
  provider: ProviderType,
  model: string,
  level: ThinkingLevel,
): Record<string, unknown> {
  switch (provider) {
    case 'official': {
      const efforts = OPENROUTER_EFFORTS.get(model);
      return efforts ? { reasoning: { effort: efforts[level] ?? efforts.medium } } : {};
    }
    case 'deepseek':
      // See LMH_EFFORT above: DeepSeek's only real request values are
      // low/high/max, remapped per-model server-side.
      return {
        thinking: { type: 'enabled' },
        reasoning_effort: LMH_EFFORT[level],
      };
    case 'kimi':
      // kimi-k3 thinks by default and exposes a reasoning_effort-only dial
      // (sending `thinking` alongside it is rejected). kimi-k2.7-code has
      // thinking always on and only accepts the special keep:'all' form, so
      // we send nothing at all. kimi-k2.6 (and unknown k2.x) has no effort
      // dial, and Moonshot rejects requests that send `thinking` and
      // `reasoning_effort` together, so every level just enables thinking.
      if (model === 'kimi-k3') {
        return { reasoning_effort: LMH_EFFORT[level] };
      }
      if (model === 'kimi-k2.7-code') {
        return {};
      }
      return { thinking: { type: 'enabled' } };
    case 'openai': {
      // 'high' lands on the top tier the model actually documents: max for
      // gpt-5.6, xhigh for gpt-5.5 / gpt-5.4 / gpt-5.4-mini, plain high for
      // anything unknown.
      if (level === 'high') {
        if (OPENAI_MAX_MODELS.has(model)) return { reasoning_effort: 'max' };
        if (OPENAI_XHIGH_MODELS.has(model)) return { reasoning_effort: 'xhigh' };
        return { reasoning_effort: 'high' };
      }
      return { reasoning_effort: level };
    }
    case 'glm':
      // glm-5.3 documents the same three intensities as DeepSeek (low/high/max)
      // and, unlike Kimi, accepts `thinking` and `reasoning_effort` together.
      // glm-5.2 only has 2 real tiers — low/medium/high all land on 'high',
      // xhigh/max/ultracode all land on 'max'. glm-5.1 / glm-5.1-air / glm-5
      // only expose the boolean thinking switch, no reasoning_effort.
      if (model === 'glm-5.3') {
        return {
          thinking: { type: 'enabled' },
          reasoning_effort: LMH_EFFORT[level],
        };
      }
      if (model === 'glm-5.2') {
        return {
          thinking: { type: 'enabled' },
          reasoning_effort: level === 'high' ? 'max' : 'high',
        };
      }
      return { thinking: { type: 'enabled' } };
    case 'anthropic':
      // Anthropic never reaches this function (it uses resolveAnthropicThinkingParam) —
      // this case exists only so TypeScript's exhaustiveness check catches a future
      // ProviderType addition that forgets to handle Thinking level here.
      return {};
    default: {
      const _exhaustive: never = provider;
      return _exhaustive;
    }
  }
}

/**
 * Thinking params for the lightweight classification call (enableThinking=false).
 * Models that always think (kimi-k3, kimi-k2.7-code, glm-5.3) can't be told to
 * stop thinking — and sending them a "disable" request would fail outright — so
 * kimi-k3 and glm-5.3 get their lowest effective strength instead of nothing,
 * while kimi-k2.7-code (which accepts neither field explicitly) just gets {}.
 * Everything else keeps thinking fully off.
 */
export function resolveOpenAIClassificationParams(
  provider: ProviderType,
  model: string,
): Record<string, unknown> {
  if (provider === 'official') {
    return model === DEFAULT_OFFICIAL_MODEL ? { reasoning: { enabled: false } } : { reasoning: { effort: 'low' } };
  }
  if (provider === 'kimi' && model === 'kimi-k3') {
    return { reasoning_effort: 'low' };
  }
  if (provider === 'glm' && model === 'glm-5.3') {
    return { thinking: { type: 'enabled' }, reasoning_effort: 'low' };
  }
  return {};
}

/**
 * Which Thinking levels are actually distinct for this provider/model, mirroring the
 * collapsing documented in resolveOpenAIThinkingParams/resolveAnthropicThinkingParam
 * above — the UI should only offer levels that produce a different real request.
 * When two stops collapse onto one request, the higher of them is the one kept.
 * An empty array means the model has no effort dial at all (thinking is a plain
 * on/off switch), so the UI shouldn't render the control.
 */
export function getSupportedThinkingLevels(provider: ProviderType, model: string): readonly ThinkingLevel[] {
  switch (provider) {
    case 'anthropic':
      // Official models (platform.claude.com/docs/en/models/overview):
      // fable-5-1 / opus-5 (incl. opus-5-5) / sonnet-5 / sonnet-4-6 /
      // opus-4-8 all support the effort ladder; only haiku-4-5 has no effort
      // dial. Unknown model ids keep the full dial — the legacy budget_tokens
      // wire path still works for them.
      if (model.startsWith('claude-haiku-4-5')) return [];
      return ALL_LEVELS;
    case 'deepseek':
      // deepseek-v4-pro collapses low->high server-side, which is what medium
      // already sends, so only medium/high are distinct there; deepseek-flash
      // keeps all three.
      return model === 'deepseek-v4-pro' ? ['medium', 'high'] : ALL_LEVELS;
    case 'official': {
      const efforts = OPENROUTER_EFFORTS.get(model);
      return ALL_LEVELS.filter(level => efforts?.[level] !== undefined);
    }
    case 'kimi':
      // Only kimi-k3 distinguishes the three stops; kimi-k2.6 and
      // kimi-k2.7-code have no effort dial at all.
      return model === 'kimi-k3' ? ALL_LEVELS : [];
    case 'openai':
      // Every openai model distinguishes all three stops — only how deep the
      // top one goes (max / xhigh / high) varies by model.
      return ALL_LEVELS;
    case 'glm':
      // glm-5.2's low and medium are the same request ('high'), so the dial
      // starts at medium there; glm-5.3 distinguishes all three.
      if (model === 'glm-5.3') return ALL_LEVELS;
      return model === 'glm-5.2' ? ['medium', 'high'] : [];
    default: {
      const _exhaustive: never = provider;
      return _exhaustive;
    }
  }
}

/**
 * Clamp `level` to the closest level actually offered for the current provider/model
 * (nearest higher first, then nearest lower), so a globally-stored preference like
 * 'low' still displays sensibly against a model that collapses it up to 'medium'
 * (glm-5.2, deepseek-v4-pro). Returns `level` unchanged if `supported` is empty
 * (no tiering to clamp to) or already contains it.
 */
export function clampThinkingLevel(level: ThinkingLevel, supported: readonly ThinkingLevel[]): ThinkingLevel {
  if (supported.length === 0 || supported.includes(level)) return level;
  const idx = ALL_LEVELS.indexOf(level);
  for (let i = idx + 1; i < ALL_LEVELS.length; i++) {
    if (supported.includes(ALL_LEVELS[i])) return ALL_LEVELS[i];
  }
  for (let i = idx - 1; i >= 0; i--) {
    if (supported.includes(ALL_LEVELS[i])) return ALL_LEVELS[i];
  }
  return level;
}
