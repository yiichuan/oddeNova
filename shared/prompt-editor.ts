export const PROMPT_EDITOR_PATH = '/local-tools/prompt-editor';
export const PROMPT_EDITOR_API = '/api/local/prompts/editor';

export interface PromptEditorFile {
  path: string;
  category: string;
  active?: boolean;
  readOnly?: boolean;
}

export interface PromptEditorSection {
  id: string;
  title: string;
  zh?: string;
  en?: string;
  zhTranslation?: { text: string; stale: boolean };
}

export interface PromptEditorDocument {
  file: PromptEditorFile;
  revision: string;
  sections: PromptEditorSection[];
  forksOnSave: boolean;
}

export interface PromptEditorChange {
  id: string;
  language: 'zh' | 'en';
  text: string;
}
