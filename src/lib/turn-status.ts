import { t } from './i18n';

// All static stage, tool, humming-field and section labels follow uiLanguage
// (zh / en, falling back to en for any other interface locale).
export type StatusKey =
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
  | 'routerCompletion'
  | 'revisionPlaybackFailed'
  | 'agentTurnRecovered';

export function turnStatus(key: StatusKey, uiLanguage?: string): string {
  return t(key, uiLanguage);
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
