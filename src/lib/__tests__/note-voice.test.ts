import { describe, expect, it } from 'vitest';
import { chordNotes, layerNamed, midiOf, noteNameOf, soundForLayer, strudelNoteName, voiceForChord, voiceForNote } from '../note-voice';

const code = `setcps(0.5)
stack(
/* @layer melody */
note("<f#4 a4 b4 d5>").s("gm_flute:2"),
/* @layer bass */
note("b2 g2 d3 a2").sound("gm_acoustic_bass"),
/* @layer pad */
note("<[d4,f#4,a4]>").s("<gm_pad_warm gm_pad_choir>"),
/* @layer drums */
s("bd sd")
)`;

describe('midiOf', () => {
  it('reads sharps, flats and Strudel spellings', () => {
    expect(midiOf('C4')).toBe(60);
    expect(midiOf('F#4')).toBe(66);
    expect(midiOf('fs4')).toBe(66);
    expect(midiOf('Eb3')).toBe(51);
    expect(midiOf('B♭3')).toBe(58);
    expect(midiOf('H4')).toBeNaN();
  });

  it('spells notes the way Strudel takes them', () => {
    expect(strudelNoteName('F♯4')).toBe('f#4');
    expect(strudelNoteName('B♭3')).toBe('bb3');
  });
});

describe('voiceForNote', () => {
  it('picks the layer that plays that exact note', () => {
    expect(voiceForNote(code, 'D5')).toEqual({ sound: 'gm_flute', variant: 2 });
    expect(voiceForNote(code, 'B2')).toEqual({ sound: 'gm_acoustic_bass' });
  });

  it('falls back to the same pitch in another octave, then to the first melodic layer', () => {
    expect(voiceForNote(code, 'G4')).toEqual({ sound: 'gm_acoustic_bass' });
    expect(voiceForNote(code, 'C#6')).toEqual({ sound: 'gm_flute', variant: 2 });
  });

  it('takes the first sound of a sound pattern, and the default synth without one', () => {
    expect(voiceForNote('note("d4 f#4")', 'D4')).toEqual({ sound: 'triangle' });
    expect(voiceForNote(code.replace('.s("gm_flute:2")', ''), 'D5')).toEqual({ sound: 'triangle' });
    expect(voiceForNote('s("bd")', 'C4')).toEqual({ sound: 'triangle' });
  });
});

describe('tagged layers', () => {
  const banked = `stack(
/* @layer keys */
note("c4 e4 g4 b4").s("gm_piano"),
/* @layer drums */
s(\`<bd [~ sd] bd sd>\`).velocity(0.8).bank("RolandTR808")
)`;

  it('plays a tagged note on its layer, even when another layer has that pitch', () => {
    expect(voiceForNote(code, 'D5')).toEqual({ sound: 'gm_flute', variant: 2 });
    expect(voiceForNote(code, 'D5', 'pad')).toEqual({ sound: 'gm_pad_warm' });
    expect(voiceForNote(code, 'D5', 'PAD')).toEqual({ sound: 'gm_pad_warm' });
  });

  it('finds a layer by the sound it plays when the tag is not a layer name', () => {
    expect(layerNamed(code, 'gm_acoustic_bass')?.voice).toEqual({ sound: 'gm_acoustic_bass' });
    expect(layerNamed(banked, 'RolandTR808_bd')?.voice).toEqual({ sound: 'RolandTR808_bd' });
    expect(layerNamed(banked, 'bd')?.voice).toEqual({ sound: 'RolandTR808_bd' });
    expect(layerNamed(code, 'strings')).toBeNull();
  });

  it('falls back to guessing when the tag names no layer', () => {
    expect(voiceForNote(code, 'D5', 'strings')).toEqual({ sound: 'gm_flute', variant: 2 });
  });

  it('plays an instrument on the middle of its range, and a drum with its bank', () => {
    expect(soundForLayer(banked, 'keys')).toEqual({ sound: 'gm_piano', note: 'g4' });
    expect(soundForLayer(banked, 'drums')).toEqual({ sound: 'RolandTR808_bd' });
    expect(soundForLayer(code, 'drums')).toEqual({ sound: 'bd' });
    expect(soundForLayer(code, 'nothing')).toBeNull();
  });
});

describe('chords', () => {
  it('spells chord names as notes around C3', () => {
    expect(chordNotes('E').map(noteNameOf)).toEqual(['e3', 'ab3', 'b3']);
    expect(chordNotes('F#m7').map(noteNameOf)).toEqual(['f#3', 'a3', 'c#4', 'e4']);
    expect(chordNotes('Dadd9').map(noteNameOf)).toEqual(['d3', 'f#3', 'a3', 'e4']);
    expect(chordNotes('G/B').map(noteNameOf)).toEqual(['b2', 'g3', 'b3', 'd4']);
    expect(chordNotes('Hm')).toEqual([]);
    expect(chordNotes('Cxyz')).toEqual([]);
  });

  it('plays a chord on the layer that plays chords', () => {
    expect(voiceForChord(code, chordNotes('D'))).toEqual({ sound: 'gm_pad_warm' });
    expect(voiceForChord('note("c4 e4").s("gm_epiano1")', chordNotes('C'))).toEqual({ sound: 'gm_epiano1' });
  });
});
