import { describe, expect, it } from 'vitest';
import { translateAbc } from '../abc-score';
import { translateDrums } from '../drum-grid';
import { isSafeChatMessageTransfer, projectChatMessageForTransfer } from '../../lib/humming-transfer';
import {
  composeAbc, composeDrums, describeSource, followingLayers, isScoreSource, recordScore, splitAbc, splitDrums,
} from '../score-source';

const ABC = [
  'T:雨意',
  'M:4/4',
  'L:1/8',
  'Q:1/4=70',
  'K:Bb',
  'V:RH sound=gm_piano gain=0.75 name="右手"',
  '!mp! d2 f2 d c B2 | c2 B A B4 |',
  'V:LH sound=gm_piano gain=0.5',
  'B,,4 F,2 D2 | G,,4 B,2 D2 |',
].join('\n');

const DRUMS = 'M:4/4\nV:KICK sound=bd\nX... .... X... .... | % |\nV:HAT sound=hh\nx.x. x.x. x.x. x.x. | % |';

/** A piece's code as writeScore lays it out. */
function piece(tracks: { code: string }[], cpm = 17.5): string {
  const indent = (text: string) => text.split('\n').map(line => (line ? `  ${line}` : line)).join('\n');
  return [`setcpm(${cpm})`, '', 'stack(', tracks.map(track => indent(track.code)).join(',\n\n'), ')'].join('\n');
}

describe('splitAbc', () => {
  it('splits a score into its header and voices, joining a voice written in several places', () => {
    const split = splitAbc(`${ABC}\nV:RH\nd4 B4 |`)!;
    expect(split.header).toEqual({ T: '雨意', M: '4/4', L: '1/8', Q: '1/4=70', K: 'Bb' });
    expect(split.order).toEqual(['RH', 'LH']);
    expect(split.voices.RH).toBe('V:RH sound=gm_piano gain=0.75 name="右手"\n!mp! d2 f2 d c B2 | c2 B A B4 |\nV:RH\nd4 B4 |');
    expect(split.voices.LH).toBe('V:LH sound=gm_piano gain=0.5\nB,,4 F,2 D2 | G,,4 B,2 D2 |');
  });

  it('gives notes written before any V: line to the default voice', () => {
    expect(splitAbc('M:4/4\nK:C\nC D E F |')).toEqual({ header: { M: '4/4', K: 'C' }, voices: { 1: 'V:1\nC D E F |' }, order: ['1'] });
  });

  it('does not split a score that switches voice inside a line', () => {
    expect(splitAbc('K:C\n[V:A] C D E F | [V:B] C,4 C,4 |')).toBeUndefined();
  });
});

describe('splitDrums', () => {
  it('splits a drum grid into its meter and voices', () => {
    expect(splitDrums(DRUMS)).toEqual({
      meter: '4/4',
      voices: { KICK: 'V:KICK sound=bd\nX... .... X... .... | % |', HAT: 'V:HAT sound=hh\nx.x. x.x. x.x. x.x. | % |' },
    });
  });
});

describe('recordScore and composeAbc', () => {
  it('records every voice and recomposes a score that translates to the same tracks', () => {
    const translation = translateAbc(ABC);
    const source = recordScore(undefined, { abc: ABC }, translation.tracks)!;
    expect(Object.keys(source.generated)).toEqual(['RH', 'LH']);
    const again = translateAbc(composeAbc(source)!);
    expect(again.tracks).toEqual(translation.tracks);
  });

  it('replaces only the voice sent again and keeps the header fields it leaves out', () => {
    const first = recordScore(undefined, { abc: ABC }, translateAbc(ABC).tracks)!;
    const resend = 'V:LH sound=gm_piano gain=0.5\nB,,8 | G,,8 |';
    const tracks = translateAbc(resend, { M: '4/4', L: '1/8', Q: '1/4=70', K: 'Bb' }).tracks;
    const next = recordScore(first, { abc: resend }, tracks)!;
    expect(next.voices.RH).toBe(first.voices.RH);
    expect(next.voices.LH).toBe(resend);
    expect(next.header).toEqual(first.header);
    expect(next.generated.RH).toBe(first.generated.RH);
    expect(next.generated.LH).not.toBe(first.generated.LH);
  });

  it('keeps the piece\'s title when some voices are resent under a title of their own, and takes a new one with the whole score', () => {
    const first = recordScore(undefined, { abc: ABC }, translateAbc(ABC).tracks)!;
    const left = `T:左手伴奏\nV:LH sound=gm_piano gain=0.5\nB,,8 | G,,8 |`;
    const next = recordScore(first, { abc: left }, translateAbc(left, first.header).tracks)!;
    expect(next.header.T).toBe('雨意');
    const whole = ABC.replace('T:雨意', 'T:晴');
    expect(recordScore(first, { abc: whole }, translateAbc(whole).tracks)!.header.T).toBe('晴');
  });

  it('drops values laid over a voice that is rewritten', () => {
    const first = recordScore(undefined, { abc: ABC }, translateAbc(ABC).tracks)!;
    first.overrides = { RH: [{ at: 0, field: 'velocity', value: 0.9 }], LH: [{ at: 1, field: 'velocity', value: 0.3 }] };
    const resend = 'V:RH sound=gm_piano\nd8 | B8 |';
    const next = recordScore(first, { abc: resend }, translateAbc(resend, first.header).tracks)!;
    expect(next.overrides).toEqual({ LH: [{ at: 1, field: 'velocity', value: 0.3 }] });
  });

  it('forgets the voices of a score it cannot split', () => {
    const first = recordScore(undefined, { abc: ABC }, translateAbc(ABC).tracks)!;
    const inline = 'K:Bb\n[V:RH] d8 | B8 |';
    const next = recordScore(first, { abc: inline }, translateAbc(inline).tracks)!;
    expect(Object.keys(next.voices)).toEqual(['LH']);
    expect(Object.keys(next.generated)).toEqual(['LH']);
  });

  it('records and recomposes a drum grid', () => {
    const drums = translateDrums(DRUMS);
    const source = recordScore(undefined, { drums: DRUMS }, drums.tracks)!;
    expect(translateDrums(composeDrums(source)!).tracks).toEqual(drums.tracks);
  });

  it('writes the tempo the code has, which a hand edit may have changed', () => {
    const translation = translateAbc(ABC);
    const source = recordScore(undefined, { abc: ABC }, translation.tracks)!;
    expect(composeAbc(source, piece(translation.tracks, 20))).toContain('Q:1/4=80');
  });
});

describe('followingLayers', () => {
  const translation = translateAbc(ABC);
  const source = recordScore(undefined, { abc: ABC }, translation.tracks)!;
  const code = piece(translation.tracks);

  it('keeps the layers whose code is what the score produced, ignoring layout and comments', () => {
    const relaid = code.replace(/\n {4}\./g, '\n        .').replace('// 右手', '// right hand');
    expect(followingLayers(source, relaid)).toMatchObject({ scored: ['RH', 'LH'], written: [] });
  });

  it('gives a layer edited by hand, or added, to the code, and drops a deleted one', () => {
    const edited = code.replace('Bb4@2', 'C5@2');
    const following = followingLayers(source, edited);
    expect(following).toMatchObject({ scored: ['LH'], written: ['RH'] });
    expect(Object.keys(following.source!.voices)).toEqual(['LH']);
    const withPad = code.replace(/\n\)$/, ',\n  /* @layer PAD */\n  note("c3").s("sawtooth")\n)');
    expect(followingLayers(source, withPad)).toMatchObject({ scored: ['RH', 'LH'], written: ['PAD'] });
    const onlyLh = piece([translation.tracks[1]]);
    expect(Object.keys(followingLayers(source, onlyLh).source!.voices)).toEqual(['LH']);
  });

  it('has nothing to follow without a source', () => {
    expect(followingLayers(undefined, code)).toEqual({ scored: [], written: ['RH', 'LH'] });
  });
});

describe('describeSource', () => {
  it('shows Session the score, and says which layers are hand-written', () => {
    const translation = translateAbc(ABC);
    const source = recordScore(undefined, { abc: ABC }, translation.tracks)!;
    const code = piece(translation.tracks).replace(/\n\)$/, ',\n  /* @layer PAD */\n  note("c3").s("sawtooth")\n)');
    const text = describeSource(source, code, true)!;
    expect(text).toContain('音层 RH、LH 由这份谱子翻译而来');
    expect(text).toContain('!mp! d2 f2 d c B2 | c2 B A B4 |');
    expect(text).toContain('音层 PAD 是手写代码');
    expect(describeSource(undefined, code, true)).toBeUndefined();
  });
});

describe('isScoreSource', () => {
  const source = recordScore(undefined, { abc: ABC, drums: DRUMS }, [...translateAbc(ABC).tracks, ...translateDrums(DRUMS).tracks])!;

  it('accepts a source and rejects malformed ones', () => {
    expect(isScoreSource(source)).toBe(true);
    expect(isScoreSource({ ...source, overrides: { RH: [{ at: 0, field: 'velocity', value: 0.5 }] } })).toBe(true);
    expect(isScoreSource({ ...source, extra: 1 })).toBe(false);
    expect(isScoreSource({ ...source, voices: { RH: 3 } })).toBe(false);
    expect(isScoreSource({ ...source, header: { X: '1' } })).toBe(false);
    expect(isScoreSource({ ...source, overrides: { RH: [{ at: 0, field: 'pan', value: 0.5 }] } })).toBe(false);
    expect(isScoreSource({ ...source, voices: { RH: 'x'.repeat(70_000) } })).toBe(false);
  });
});

describe('score source on messages', () => {
  const source = recordScore(undefined, { abc: ABC }, translateAbc(ABC).tracks)!;

  it('travels with an assistant message to the cloud, and only there', () => {
    const message = { id: 'r', role: 'assistant' as const, content: 'ok', code: 'x', timestamp: 1, scoreSource: source };
    expect(isSafeChatMessageTransfer(message)).toBe(true);
    expect(projectChatMessageForTransfer(message).scoreSource).toEqual(source);
    expect(isSafeChatMessageTransfer({ ...message, role: 'user' })).toBe(false);
    expect(isSafeChatMessageTransfer({ ...message, scoreSource: { ...source, voices: { RH: 1 } } })).toBe(false);
  });
});
