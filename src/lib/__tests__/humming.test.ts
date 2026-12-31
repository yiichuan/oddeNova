import { describe, expect, it } from 'vitest';
import { decodeHummingMelody } from '../humming-decoder';
import { noteFramesToTime, outputToNotesPoly } from '@spotify/basic-pitch';
import { buildHummingTakeReport, summarizeHumming } from '../humming-context';
import { isSafeChatMessageTransfer, projectChatMessageForTransfer } from '../humming-transfer';
import { conversationHistoryFromMessages } from '../conversation-history';
import { hummingAttachment, hummingRecording } from './fixtures/humming';

describe('humming melody and transfer', () => {
  it('preserves ordered takes across transfer and reports each take\'s melody', () => {
    const first = hummingAttachment();
    const second = { ...hummingAttachment(), id: '22222222-2222-4222-8222-222222222222' };
    second.transcription.notes[0].pitchMidi = 67;
    const message = {
      id: 'user-1', role: 'user' as const, content: '', timestamp: 1,
      humming: { ...first, additionalTakes: [second] },
    };
    const transferred = projectChatMessageForTransfer(message);
    expect(transferred.humming?.additionalTakes).toEqual([second]);
    expect(buildHummingTakeReport({ ...first, understanding: { melodyStyle: 'Folk' } }))
      .toMatchObject({ interpretation_reference: { melodyStyle: 'Folk' } });
    expect(buildHummingTakeReport(second)).toMatchObject({
      interpretation_reference: null, notes: expect.arrayContaining([expect.objectContaining({ pitch: 'G4' })]),
    });
    expect(isSafeChatMessageTransfer({
      ...message, humming: { ...first, additionalTakes: [{ ...second, blob: new Blob() }] },
    })).toBe(false);
  });

  it('carries a take not read yet as the recording alone, and only with all of its melody once read', () => {
    const recording = hummingRecording();
    const message = { id: 'user-1', role: 'user' as const, content: 'play it', timestamp: 1, humming: recording };
    expect(projectChatMessageForTransfer(message).humming).toEqual(recording);
    expect(isSafeChatMessageTransfer({ ...message, humming: { ...recording, trimStartSeconds: 0 } })).toBe(false);
    expect(buildHummingTakeReport(recording)).toBeNull();
  });

  it('keeps every SDK note, including simultaneous pitches and repeated attacks', () => {
    const frames = Array.from({ length: 120 }, () => Array<number>(88).fill(0));
    const onsets = frames.map(frame => frame.slice());
    for (const [pitch, start, end] of [[60, 8, 28], [60, 29, 46], [72, 8, 34], [64, 70, 90]]) {
      for (let frame = start; frame < end; frame += 1) frames[frame][pitch - 21] = 0.8;
      onsets[start][pitch - 21] = 0.9;
    }
    const expected = noteFramesToTime(outputToNotesPoly(frames, onsets))
      .sort((left, right) => left.startTimeSeconds - right.startTimeSeconds);
    const result = decodeHummingMelody(frames, onsets);
    expect(expected).toHaveLength(4);
    expect(result.notes.map(note => note.pitchMidi)).toEqual(expected.map(note => note.pitchMidi));
    for (const [index, note] of result.notes.entries()) {
      expect(result.trimStartSeconds + note.startSeconds).toBeCloseTo(expected[index].startTimeSeconds, 12);
      expect(note.durationSeconds).toBe(expected[index].durationSeconds);
    }
  });

  it('keeps the style from legacy understanding metadata across transfer and later history', () => {
    const reference = {
      melodyStyle: 'Mellow folk with a fingerpicked guitar lead',
      bpm: '96',
      timeSignature: '4/4',
      chords: 'unknown',
      key: 'C major',
      rhythm: 'Two short phrases separated by a pause.',
    };
    const message = {
      id: 'user-1', role: 'user' as const, content: '', timestamp: 1,
      humming: { ...hummingAttachment(), understanding: reference },
    };
    const restored = JSON.parse(JSON.stringify(projectChatMessageForTransfer(message)));
    expect(isSafeChatMessageTransfer(restored)).toBe(true);
    const style = { melodyStyle: reference.melodyStyle };
    expect(restored.humming).toEqual({ ...message.humming, understanding: style });
    // Later turns get the takes themselves and summarize them; the note data stays out of the text.
    const [turn] = conversationHistoryFromMessages([restored]);
    expect(turn.content).toBe('');
    expect(turn.humming).toEqual(restored.humming);
    expect(summarizeHumming(turn.humming, [3])).toBe(
      '[hummed recording, one take (#3)\n take #3: 1 notes over 4.1 s, range C4; opens C4; style: Mellow folk with a fingerpicked guitar lead]',
    );
    expect(isSafeChatMessageTransfer({
      ...message, humming: { ...message.humming, understanding: { ...reference, notes: 'G8' } },
    })).toBe(false);
  });

  it.each(['blob', 'pcm', 'audioUrl', 'localPath'])('rejects local-only %s in a melody attachment', (field) => {
    const message = {
      id: 'user-1', role: 'user' as const, content: '', timestamp: 1,
      humming: { ...hummingAttachment(), [field]: 'device-local data' },
    };
    expect(isSafeChatMessageTransfer(message)).toBe(false);
    expect(() => projectChatMessageForTransfer(message)).toThrow('Unsafe');
  });
});

 it('preserves main branch image attachments, choice markers and layer notes in transfers', () => {
  const message = {
    id: 'combined', role: 'user' as const, content: 'arrange', timestamp: 1,
    selectedChoice: true as const, layerNotes: { piano: 'Warm piano' },
    images: [{ id: 'image', name: 'score.jpg', mimeType: 'image/jpeg', width: 100, height: 100,
      size: 1000, path: 'owner/image.jpg', publicUrl: 'https://example.com/score.jpg' }],
    humming: hummingAttachment(),
  };
  expect(isSafeChatMessageTransfer(message)).toBe(true);
  expect(projectChatMessageForTransfer(message)).toEqual(message);
});

it('still accepts messages that stored a section view, but no longer carries it', () => {
  const message = {
    id: 'reply', role: 'assistant' as const, content: 'done', timestamp: 1,
    code: 'stack(/* @layer a */ s("bd"))', sectionCode: 'arrange([4, stack(/* @layer a */ s("bd"))])',
  };
  expect(isSafeChatMessageTransfer(message)).toBe(true);
  const { sectionCode: _dropped, ...carried } = message;
  expect(projectChatMessageForTransfer(message)).toEqual(carried);
});

it('retains tool findings and their creative application when transferring a conversation', () => {
  const message = {
    id: 'image-progress', role: 'progress' as const, content: 'Inspect reference image', timestamp: 1,
    progressKind: 'router_progress' as const,
    routerProgress: {
      kind: 'tool' as const, title: 'Inspect reference image', toolAction: 'inspect images',
      detail: 'Blue gradient', application: 'Use a soft background melody.',
    },
  };
  expect(isSafeChatMessageTransfer(message)).toBe(true);
  expect(projectChatMessageForTransfer(message)).toEqual(message);
  expect(isSafeChatMessageTransfer({
    ...message, routerProgress: { ...message.routerProgress, application: { text: 'Invalid' } },
  })).toBe(false);
});

it('preserves manual edit markers and legacy manualEditCode snapshots (including empty string) in transfers', () => {
  const manualEditMsg = {
    id: 'edit-1', role: 'assistant' as const, content: 'Edited by hand.', timestamp: 1,
    code: 's("bd sd")', revisionId: 'rev-edit', manualEdit: true as const,
  };
  expect(isSafeChatMessageTransfer(manualEditMsg)).toBe(true);
  expect(projectChatMessageForTransfer(manualEditMsg)).toEqual(manualEditMsg);
  expect(isSafeChatMessageTransfer({ ...manualEditMsg, manualEdit: false })).toBe(false);

  for (const manualEditCode of ['s("bd sd")', '']) {
    const legacyUserMsg = {
      id: 'user-edit', role: 'user' as const, content: 'add bass', timestamp: 2,
      manualEditCode,
    };
    expect(isSafeChatMessageTransfer(legacyUserMsg)).toBe(true);
    expect(projectChatMessageForTransfer(legacyUserMsg)).toEqual(legacyUserMsg);
  }
  expect(isSafeChatMessageTransfer({
    id: 'user-bad', role: 'user', content: 'add bass', timestamp: 2, manualEditCode: 123,
  })).toBe(false);
});
