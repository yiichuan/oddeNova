import type { ConversationTurn } from '../agent/loop';
import type { ChatMessage } from '../hooks/useChat';
import { projectHummingAttachment } from './humming-transfer';
import { stripLegacyReplyLanguageHeader } from './legacy-reply-language';

type ConversationMessage = ChatMessage & { role: 'user' | 'assistant' };

function isConversationMessage(message: ChatMessage): message is ConversationMessage {
  return (message.role === 'user' || message.role === 'assistant') && !message.isGreeting && !message.manualEdit;
}

export function conversationHistoryFromMessages(messages: ChatMessage[]): ConversationTurn[] {
  return messages
    .filter(isConversationMessage)
    .map((message) => {
      // The takes travel as they are; each reader of the history summarizes them.
      const humming = message.role === 'user' ? projectHummingAttachment(message.humming) : null;
      return { role: message.role,
        content: message.role === 'assistant' ? stripLegacyReplyLanguageHeader(message.content) : message.content,
        ...(humming ? { humming } : {}),
        ...(message.images?.length ? { images: message.images } : {}),
        ...(message.webResearch?.length ? { webResearch: message.webResearch } : {}),
        ...(message.imageReadings?.length ? { imageReadings: message.imageReadings } : {}) };
    });
}

export function conversationHistoryBefore(messages: ChatMessage[], messageId: string): ConversationTurn[] {
  const index = messages.findIndex((message) => message.id === messageId);
  if (index < 0) return [];
  return conversationHistoryFromMessages(messages.slice(0, index));
}
