import { t } from '../lib/i18n';
import type { ExecutionReceipt } from '../services/llm';

// A receipt describes an observed client event. It must be available even
// when synthesis fails. For languages without copy use language-neutral status.
const messages = {
  agentRouterExecutionFailed: ['変更できませんでした。元のバージョンを保持しました。', 'La modification a échoué. Version conservée.', 'No se pudo editar. Se conservó la versión actual.', '⚠️ 🎼'],
  agentRouterNoChange: ['変更はありません。', 'Aucune modification.', 'Sin cambios.', '🎼 ＝'],
  agentRouterCreated: ['新しい曲を保存しました。', 'Nouvelle composition enregistrée.', 'Nueva composición guardada.', '🎼 ✓'],
  agentRevisionSaved: ['変更を保存しました。', 'Modifications enregistrées.', 'Cambios guardados.', '💾 ✓'],
  agentRevisionPlaybackFailed: ['保存しましたが、再生できませんでした。', 'Enregistrement réussi, lecture impossible.', 'Cambios guardados. Error de reproducción.', '💾 ✓ · ▶ ⚠️'],
  agentRevisionStale: ['曲が更新されました。もう一度お試しください。', 'La composition a changé. Réessayez.', 'La composición cambió. Vuelve a intentarlo.', '🎼 ↻'],
  interrupted: ['中断しました。', 'Interrompu.', 'Interrumpido.', '⏹'],
  agentResponseFailed: ['再試行してください。', 'Veuillez réessayer.', 'Vuelve a intentarlo.', '⚠️ ↻'],
};

export function turnMessage(key: keyof typeof messages, language?: string) {
  const base = language?.split('-')[0];
  if (!base || base === 'zh' || base === 'en') return t(key, base);
  return messages[key][base === 'ja' ? 0 : base === 'fr' ? 1 : base === 'es' ? 2 : 3];
}

export function formatExecutionReceipt(created: boolean, receipt: ExecutionReceipt, language?: string): string {
  switch (receipt.status) {
    case 'failed': return turnMessage('agentRouterExecutionFailed', language);
    case 'no_change': return turnMessage('agentRouterNoChange', language);
    case 'saved': return turnMessage(created ? 'agentRouterCreated' : 'agentRevisionSaved', language);
  }
}
