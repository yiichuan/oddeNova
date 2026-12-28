import { t } from './i18n';

// Static labels are rendered locally in the same languages as the execution
// receipts. For other languages leave the animated stage and a neutral marker.
// The Router's own narration is already in the requested language.
const labels = {
  thinking: ['考え中…', 'Réflexion…', 'Pensando…'],
  routerSystemSending: ['送信中…', 'Envoi…', 'Enviando…'],
  routerSystemProcessing: ['リクエストを処理中…', 'Traitement de la demande…', 'Procesando tu solicitud…'],
  routerStageRouting: ['内容を確認中…', 'Analyse de la demande…', 'Entendiendo la solicitud…'],
  routerStageImage: ['画像を確認中…', 'Examen de l’image…', 'Analizando la imagen…'],
  routerStageHumming: ['ハミングを聴いています…', 'Écoute du fredonnement…', 'Escuchando el tarareo…'],
  routerStageWeb: ['ウェブを検索中…', 'Recherche sur le Web…', 'Buscando en la web…'],
  routerStageWebPage: ['ページを読んでいます…', 'Lecture de la page…', 'Leyendo la página…'],
  searchingSamples: ['音色を検索中…', 'Recherche de sons…', 'Buscando sonidos…'],
  routerStageAnalysis: ['分析中…', 'Analyse…', 'Analizando…'],
  routerStageComposition: ['編曲中…', 'Arrangement…', 'Preparando el arreglo…'],
  routerStageStructure: ['構想中…', 'Réflexion…', 'Pensando…'],
  routerStageValidation: ['編曲を確認中…', 'Vérification de l’arrangement…', 'Revisando el arreglo…'],
  routerStageRepair: ['コードを修正中…', 'Correction du code…', 'Corrigiendo el código…'],
  preparingToPlay: ['再生の準備中…', 'Préparation de la lecture…', 'Preparando la reproducción…'],
  routerStageReply: ['返信を書いています…', 'Rédaction de la réponse…', 'Redactando la respuesta…'],
  readingStrudelDocs: ['Strudel の資料を確認中…', 'Consultation de la documentation Strudel…', 'Consultando la documentación de Strudel…'],
  readingStyleGuide: ['スタイルガイドを確認中…', 'Lecture du guide de style…', 'Consultando la guía de estilo…'],
  readScore: ['楽譜を読んでいます…', 'Lecture de la partition…', 'Leyendo la partitura…'],
  runningTool: ['処理中…', 'Traitement…', 'Procesando…'],
  hummingReadingWaveform: ['音高とリズムを識別中…', 'Analyse des notes et du rythme…', 'Identificando notas y ritmo…'],
  hummingAnalysisSummary: ['ハミングの分析', 'Analyse du fredonnement', 'Análisis del tarareo', '♪'],
  hummingWaveformReadComplete: ['音高、音の長さと休符を識別しました', 'Notes, durées et pauses identifiées', 'Notas, duraciones y pausas identificadas', '♪ ✓'],
  hummingStyleAnalysisFailed: ['スタイル不明', 'Style inconnu', 'Estilo desconocido', '—'],
  hummingReportUnknown: ['不明', 'Inconnu', 'Desconocido', '—'],
  hummingReportTake: ['ハミング', 'Fredonnement', 'Tarareo', '♪'],
  hummingReportTempo: ['推定テンポ', 'Tempo estimé', 'Tempo estimado', '♩'],
  hummingReportMeter: ['推定拍子', 'Mesure estimée', 'Compás estimado', '𝄴'],
  hummingReportRange: ['音域', 'Tessiture', 'Registro', '↕'],
  hummingReportNotes: [' 音', ' notes', ' notas', ' ♪'],
  hummingReportPitches: ['音の並び', 'Suite de notes', 'Secuencia de notas', '→'],
  hummingReportStyle: ['スタイル', 'Style', 'Estilo', '♫'],
  actionsTitle: ['作業の流れ', 'Étapes', 'Proceso', '☷'],
  favoritesReasoningTitle: ['構想の流れ', 'Processus de réflexion', 'Proceso de ideación', '◌'],
  reasoningTitle: ['構想', 'Réflexion', 'Ideación', '◌'],
  routerArrangement: ['編曲', 'Arrangement', 'Arreglo', '♪'],
  routerCompletion: ['完了', 'Finalisation', 'Finalización', '✓'],
  revisionPlaybackFailed: ['更新済み・再生に失敗', 'Code mis à jour · échec de la lecture', 'Código actualizado · error de reproducción', '▶ ⚠'],
  agentTurnRecovered: ['中断されました。もう一度お試しください。', 'Réponse interrompue. Réessayez.', 'Respuesta interrumpida. Vuelve a intentarlo.', '⏹ ↻'],
} as const;

export type StatusKey = keyof typeof labels;

export function turnStatus(key: StatusKey, language?: string | null): string {
  if (language === null) return '…';
  const base = language?.split('-')[0];
  if (!base || base === 'zh' || base === 'en') return t(key, base);
  const copy: readonly string[] = labels[key];
  return copy[base === 'ja' ? 0 : base === 'fr' ? 1 : base === 'es' ? 2 : 3] ?? '…';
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

export function formatToolCall(name: string, language?: string | null) {
  return turnStatus(Object.hasOwn(tools, name) ? tools[name] : 'runningTool', language);
}
