import { t } from './i18n';
import { isSystemNoticeKey, type SystemNoticeKey } from './system-notice';

// All static stage, tool, humming-field and section labels follow uiLanguage
// (zh / en, falling back to en for any other interface locale).
export type StatusKey =
  | SystemNoticeKey
  | 'thinking'
  | 'routerStageSubmitting'
  | 'routerStagePreparing'
  | 'routerStageRouting'
  | 'routerStageImage'
  | 'routerStageHumming'
  | 'routerStageWeb'
  | 'routerStageWebPage'
  | 'searchingSamples'
  | 'routerStageAnalysis'
  | 'routerStagePreview'
  | 'routerStageComposition'
  | 'routerStageStructure'
  | 'routerStageValidation'
  | 'routerStageRepair'
  | 'preparingToPlay'
  | 'routerStageReply'
  | 'readingStrudelDocs'
  | 'readingStyleGuide'
  | 'readScore'
  | 'runningTool'
  | 'hummingReadingWaveform'
  | 'hummingAnalysisSummary'
  | 'hummingWaveformReadComplete'
  | 'hummingStyleAnalysisFailed'
  | 'hummingReportUnknown'
  | 'hummingReportTake'
  | 'hummingReportTempo'
  | 'hummingReportMeter'
  | 'hummingReportRange'
  | 'hummingReportNotes'
  | 'hummingReportPitches'
  | 'hummingReportStyle'
  | 'actionsTitle'
  | 'favoritesReasoningTitle'
  | 'reasoningTitle'
  | 'routerArrangement'
  | 'routerReview'
  | 'routerCompletion'
  | 'revisionPlaybackFailed';

export function turnStatus(key: StatusKey, uiLanguage?: string): string {
  return t(key, uiLanguage);
}

const PLAYBACK_FAILED_SUFFIXES = [
  `\n\n${t('agentRevisionPlaybackFailed', 'zh')}`,
  `\n\n${t('agentRevisionPlaybackFailed', 'en')}`,
] as const;

/**
 * Renders client-owned static assistant notices in the live `uiLanguage`
 * while keeping model-generated prose untouched in its original language.
 * Never rewrites unmarked assistant prose based on bare text suffixes.
 */
export function resolveAssistantNoticeContent(
  message: { content: string; systemNotice?: SystemNoticeKey; playbackFailedNotice?: true; manualEdit?: true },
  uiLanguage?: string,
): string {
  const noticeKey = message.systemNotice ?? (message.manualEdit ? 'manualEditSaved' : undefined);
  if (noticeKey && isSystemNoticeKey(noticeKey)) {
    const base = turnStatus(noticeKey, uiLanguage);
    return message.playbackFailedNotice
      ? `${base}\n\n${turnStatus('agentRevisionPlaybackFailed', uiLanguage)}`
      : base;
  }
  if (message.playbackFailedNotice) {
    const matchedSuffix = PLAYBACK_FAILED_SUFFIXES.find((suffix) => message.content.endsWith(suffix));
    const body = matchedSuffix ? message.content.slice(0, -matchedSuffix.length) : message.content;
    return `${body}\n\n${turnStatus('agentRevisionPlaybackFailed', uiLanguage)}`;
  }
  return message.content;
}

const tools: Record<string, StatusKey> = {
  searchSamples: 'searchingSamples',
  strudelDocs: 'readingStrudelDocs',
  styleGuide: 'readingStyleGuide',
  setCode: 'routerStageComposition',
  editCode: 'routerStageComposition',
  writeScore: 'routerStageComposition',
  getScore: 'readScore',
  analyzeHummingWaveform: 'hummingReadingWaveform',
  readHumming: 'routerStageHumming',
  readImage: 'routerStageImage',
  readWebImage: 'routerStageImage',
  webSearch: 'routerStageWeb',
  readWebPage: 'routerStageWebPage',
  validate: 'routerStageValidation',
  commit: 'preparingToPlay',
};

export function formatToolCall(name: string, uiLanguage?: string): string {
  return turnStatus(Object.hasOwn(tools, name) ? tools[name] : 'runningTool', uiLanguage);
}
