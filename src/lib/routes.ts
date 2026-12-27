import { PROMPT_EDITOR_PATH } from '../../shared/prompt-editor';
export { PROMPT_EDITOR_PATH };

/** Path routing shared by every entry; no UI, audio or storage dependencies. */
export const LEARN_PATH_PREFIX = '/learn';
export const LOCAL_TOOLS_PATH = '/local-tools';
export const CODEX_AGENT_URL = '/?agent=codex';
export const CODEX_ENVIRONMENT_PATH = LOCAL_TOOLS_PATH + '/codex-environment';
export const AGENT_WORKFLOW_PATH = LOCAL_TOOLS_PATH + '/agent-workflow';
export const CONVERSATION_PREVIEW_PATH = LOCAL_TOOLS_PATH + '/conversation-preview';
export const CONSOLE_PATH = '/console';

/** The model console: which model the official experience uses, for administrators only. */
export function isConsolePath(pathname: string = window.location.pathname): boolean {
  return pathname === CONSOLE_PATH || pathname === `${CONSOLE_PATH}/`;
}

export function isConversationPreviewPath(pathname: string = window.location.pathname): boolean {
  return pathname === CONVERSATION_PREVIEW_PATH || pathname === CONVERSATION_PREVIEW_PATH + '/';
}

/** True for the tutorial entry's own path space. Reads the current page by default. */
export function isLearnPath(pathname: string = window.location.pathname): boolean {
  return pathname.startsWith(LEARN_PATH_PREFIX);
}

/** Standalone annotation browser; catalog JSON lives under /sample-annotations/. */
export function isSampleLibraryPath(pathname: string = window.location.pathname): boolean {
  return pathname === '/sample-library' || pathname === '/sample-library/';
}

export function isLocalToolsPath(pathname: string = window.location.pathname): boolean {
  return pathname === LOCAL_TOOLS_PATH || pathname === `${LOCAL_TOOLS_PATH}/`;
}

export function isPromptEditorPath(pathname: string = window.location.pathname): boolean {
  return pathname === PROMPT_EDITOR_PATH || pathname === PROMPT_EDITOR_PATH + '/';
}

export function isPromptComparePath(pathname: string = window.location.pathname): boolean {
  return pathname === `${LOCAL_TOOLS_PATH}/prompt-compare`
    || pathname === `${LOCAL_TOOLS_PATH}/prompt-compare/`;
}

export function isAgentWorkflowPath(pathname: string = window.location.pathname): boolean {
  return pathname === AGENT_WORKFLOW_PATH || pathname === AGENT_WORKFLOW_PATH + '/';
}

export function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}
