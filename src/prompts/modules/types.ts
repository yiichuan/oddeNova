export type PromptLanguage = 'zh' | 'en';

/** A prompt module: the same section in each prompt language, kept side by side so both stay in sync. */
export type PromptModule = Record<PromptLanguage, string>;
