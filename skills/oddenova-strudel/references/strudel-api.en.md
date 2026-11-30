This sheet holds the mental model, the notation and the writings that most often fail silently; look up full function details with `strudelDocs` when needed. Numbers, notes, chords and rhythms here are placeholders — decide them from the musical goal instead of copying them as templates.

### Mental model
- **The cycle** is the unit of time: a mini-notation string spreads all its steps over one cycle by default, so adding steps makes it denser, not longer. Set the tempo first: `setcpm(BPM/4)` or `setcps(BPM/240)` (4/4 with one bar per cycle, e.g. 120 BPM → `setcpm(120/4)`).
- **Structure comes from the left**: `a.method(b)` keeps the rhythm of a; b only supplies values at each event onset — `note("c e g").gain("0.5 1")` is still 3 notes.
- **Signals are sampled once per event onset**: `sine`, `perlin`, `rand` and friends have no rhythm of their own; on sparse notes, `.lpf(sine.range(...).slow(8))` moves in steps. For continuous change, add events with `.segment(n)` or use modulation that runs inside the voice, such as `lpsync`/`lprate`/`lfo`.
- **The orbit decides whether reverb and delay are shared**: each orbit has one reverb and one delay, and every layer defaults to orbit 1. `room`/`delay` are per-event send levels, but `roomsize`, `roomfade`, `delaytime`, `delayfeedback` and similar configure the whole unit, so different values on one orbit override each other; put layers that need different spaces on different `.orbit(n)`. For real sidechain use `.duckorbit(n)`: the kick gets `.duckorbit(2)`, the ducked layer `.orbit(2)`.
- **"At the same time" and "one after another" are independent**: `stack` and `$:` make things sound together; `arrange`, `<>`, `cat`, `pick` and `mask` order them in time.

### Mini-notation
- Symbols: space for sequence, `[]` subsequence, `.` grouping without brackets, `<>` one item per cycle, `*N` faster/repeat, `/N` slower, `,` in parallel, `~` or `-` rest, `@N` weight, `!N` repeat without speeding up, `?`/`?0.3` drop by chance, `(k,n,r)` Euclidean rhythm (each argument may be a pattern), `{a b c, d e}` polymeter and `{...}%N` N steps per cycle, `0 .. 7` integer range, `:` attaches arguments (`"bd:3"`, `.lpf("800:8")`), `a | b` random choice per cycle.
- **Time windows**: `<v1 … vk>` lasts k cycles; `/N` stretches **each step** to N cycles, k×N in total; `<0@4 1@24 0@4>` lasts 32 cycles (in at 4, out at 28). `@` weights and `/N` multiply — do not stack them. Inside `<>`, `[…]@N` stretches the whole group across N cycles; to repeat it every bar for N bars write `[…]!N` (`<[bd*4]@8>` plays four kicks across eight bars).
- **Pitfalls**: `_` (hold) at the start of a `,` branch or inside `[]` causes a parse error — use an explicit value or `@N`; no `|` at the top level of `<>` (write `<[c|e] g>`); `;` is not mini-notation (write simultaneous chord groups as `<[c3,e3] [g3,b3]>`) — `validate` reports a Mini-notation error. In value patterns (`.gain("...")`, `.lpf("...")`, etc.) never use `_` or `~`; always write explicit numbers.

### Sounds & samples
- Synths: `.s("sawtooth"|"sine"|"square"|"triangle"|"supersaw"|"pulse")`, noise `white`/`pink`/`brown`. For other built-in sounds (melodic samples, GM instruments, Dirt samples, drum-machine banks, and so on), take the name and playback from the `searchSamples` results; sounds already in the current code and custom sample names declared in it by an inline literal `samples({...})` registration may also be used. Do not invent, guess, or use undeclared or dynamically generated names (e.g., "superpad", "rhodes", "strings").
- Drums: `bd sd hh rs cp cb lt mt ht 808bd 808sd 808oh 808hc`. Drum-machine banks: `.bank("RolandTR808")` — when using `.bank()`, use bank-specific suffixes `bd sd hh oh cp cb lt mt ht perc rim sh cr` (note: the bank's rimshot is `rim`, not `rs`; `rs` is only valid without a bank).

### Writings that fail silently (no error, wrong sound)
1. `scale("C4 minor pentatonic")`: inside double quotes the spaces split it into a 3-step pattern with wrong notes. Spell `root[octave]:type`, joining multi-word types with colons: `C4:minor:pentatonic`, `C:harmonic:minor`.
2. `n("…").set(chords)` must be followed by `.voicing()`, otherwise there is no pitch.
3. Adding a bare number to a `note`/`n` pattern does nothing: `note("c3").add(7)` is unchanged. Write `.add(note(7))`, or compute before wrapping: `n("0 2".add("<0 1>"))`.
4. `.add(s("…"))` does not layer samples; it yields an empty pattern. Use `s("bd*4, ~ sd")` or `stack(...)`.
5. Structure direction decides articulation: `chords.n("[0 0 7 0]*2").voicing()` takes its structure from `chords`, collapsing the `.n()` rhythm to one hit per chord change; for rhythmic bass, arps and melody put the rhythm on the left: `n("[0 0 7 0]*2").set(chords).voicing()`.
6. Slow signals on sparse notes move in steps (see the mental model).
7. Layers on one orbit with different `roomsize`/`delaytime`/`delayfeedback` override each other.
8. `cat([3, pat], ...)` is not weighted; use `stepcat` for weights or `arrange` for sections in cycles.
9. Only the last instance of an effect in a chain survives: `.lpf(100).distort(2).lpf(800)` keeps only `lpf(800)`.
10. `chorus`, `accelerate`, `amp`, `leslie`, `squiz`, `scrub` and similar exist but the browser engine ignores them.
11. TidalCycles `by`, and `whenmod`, `fix`, `unless`, `lpfq`, do not exist here (`sometimesBy`, `someCyclesBy`, `within`, `lastOf`, `lpq` all do).

### Harmony (a toolbox, use as needed)
- `chord("<...>/N")` gives a progression, `.dict("ireal")` picks a voicing dictionary, `.voicing()` produces concrete notes, `.anchor("c5")`, `.mode("root:g2")` and `.offset(n)` shape register and inversion; store `chord(...).dict("ireal")` in `let chords` for layers to derive from. Chord content, count and harmonic rhythm all follow the musical goal.
- These are not a fixed pipeline: you may use `chord()` without voicing, only root motion, or rely entirely on the melody's own landing points — the only criterion is whether pitch needs a stronger tie to the harmony (see "Motif and melody" under "Composition and arrangement").

### Evolving lines (a default technique, not tied to any one layer)
- By default bake the variation into the mini-notation itself so the line evolves on its own, rather than waiting for the user to ask for something "longer / richer"; you decide which layers should be richer. `<a b c>` advances one step per cycle; **nesting** `<a <b c>>` makes the inner step advance only when its turn comes, so the line's true period is the LCM of the layers — it takes a dozen-plus cycles to repeat and sounds like a composed long melody. E.g. melody `"[0 <4 3 <2 5>>*2](<3 5>,8)"`. Same for density: `*<2!3 4>`, Euclidean `(<3 5>,8)`. For occasional embellishment add `.chunk(4, fast(2))`, `.sometimes(ply("2"))`, `.every(4, rev)`.
- **Key: nested alternation must ride on a fast articulation grid (e.g. `*2`/`*4`) and evolve via "which note fires", not by slowing the whole line with `/N` to fabricate a long period.** `/N` only buys "non-repetition" while sacrificing the articulation rate — at slow tempo it smears each note into a multi-second sustain. `/N` legitimately belongs to harmonic rhythm (`chord("<...>/N")`, changing chord every few bars) and arrangement entrance/exit windows (`<0@a 1@b>`); **it does not belong on a played melodic line's `.n()` pattern**. One more distinction: harmonic rhythm is "how often the chord changes", not "how long a note rings" — a layer carrying the harmony that holds each chord across its whole span is sustain again, and must re-trigger into a pulse rather than be held.

### Function index
Available function names by category, without descriptions. When unsure about a parameter, or before using a function you have not used this turn, look it up with `strudelDocs` first, listing every function and topic you need in one call (topics: program-structure, mini-notation, pitch-harmony, sound-sources, envelopes, effects-orbit, modulation, time-rhythm, phrasing-articulation, variation, arrangement-recipes, pitfalls).
- Structure & combination: stack, seq, cat, stepcat, arrange, seqPLoop, polymeter, silence, gap, run, binaryN, xfade
- Selection & masking: pick, pickmod, pickF, inhabit, squeeze, mask, struct, set, keep, invert
- Tempo & time: setcps, setcpm, cpm, fast, slow, hurry, early, late, rev, palindrome, iter, iterBack, ply, segment, compress, zoom, focus, linger, fastGap, inside, outside, ribbon, repeatCycles
- Rhythm & groove: swingBy, swing, press, pressBy, brak, euclid, euclidRot, euclidLegato, euclidish, beat, pace
- Conditional & variation: firstOf, every, lastOf, when, within, chunk, chunkBack, fastChunk, filterWhen, into
- Layering & echoes: superimpose, layer, off, echo, echoWith, plyWith, jux, juxBy, apply
- Randomness: sometimesBy, sometimes, often, rarely, almostNever, almostAlways, someCyclesBy, someCycles, degradeBy, degrade, undegradeBy, choose, wchoose, chooseCycles, wchooseCycles, shuffle, scramble, seed
- Continuous signals: sine, cosine, saw, isaw, tri, square, sine2, saw2, rand, rand2, perlin, berlin, irand, brand, brandBy, time, signal, range, rangex, range2
- Pitch & harmony: note, n, freq, scale, transpose, scaleTranspose, rootNotes, chord, dict, voicing, anchor, mode, offset, octaves, arp, arpWith, octave
- Arithmetic: add, sub, mul, div, mod, round, floor, ceil
- Sound sources & samples: s, sound, bank, samples, begin, end, speed, loop, cut, loopAt, fit, chop, striate, slice, splice, stretch
- Synth parameters: unison, detune, spread, noise, vib, vibmod, fm, fmh, fmattack, fmdecay, fmsustain, fmrelease, fmenv, fmwave, pw, pwrate, pwsweep
- Envelopes & duration: attack, decay, sustain, release, adsr, clip, legato, duration, penv, pattack, pdecay, prelease, pcurve, lpenv, hpenv, bpenv, lpattack, lpdecay, lpsustain, lprelease, fanchor
- Filters: lpf, lpq, hpf, hpq, bpf, bpq, ftype, drive, vowel, djf
- Distortion & dynamics: distort, crush, coarse, shape, gain, velocity, postgain, compressor, transient
- Modulation effects: tremolo, tremolosync, tremolodepth, phaser, phaserdepth, phasercenter, phasersweep, lfo, lprate, lpsync, lpdepth
- Space, orbit & sidechain: pan, room, roomsize, roomlp, roomdim, roomfade, dry, delay, delaytime, delaysync, delayfeedback, orbit, duckorbit, duckdepth, duckonset, duckattack
