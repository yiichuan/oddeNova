// BPM: 108 | 4/4
setcpm(27)

stack(
  /* @layer KICK */
  // Kick, the same groove, bars 5–8 and 11–12
  s(`<
    ~!4
    [[bd ~ ~ ~] [~ ~ bd ~] [~ ~ bd ~] ~]
    [[bd ~ ~ ~] [~ ~ bd ~] [~ ~ bd ~] [~ ~ bd ~]]
    [[bd ~ ~ ~] [~ ~ bd ~] [~ ~ bd ~] ~]!2
    ~!2
    [[bd ~ ~ ~] [~ ~ bd ~] [~ ~ bd ~] ~]
    [[bd ~ ~ ~] [~ ~ bd ~] [~ ~ bd ~] [~ ~ bd ~]]
    ~!2
  >`)
    .velocity(`<
    0!4
    [[1 0 0 0] [0 0 0.75 0] [0 0 1 0] 0]
    [[1 0 0 0] [0 0 0.75 0] [0 0 1 0] [0 0 0.75 0]]
    [[1 0 0 0] [0 0 0.75 0] [0 0 1 0] 0]!2
    0!2
    [[1 0 0 0] [0 0 0.75 0] [0 0 1 0] 0]
    [[1 0 0 0] [0 0 0.75 0] [0 0 1 0] [0 0 0.75 0]]
    0!2
  >`)
    .gain(0.9),

  /* @layer SNARE */
  // Snare on two and four, bars 5–8 and 11–12, with a ghost note closing bar 8
  s(`<
    ~!4
    [~ [sd ~ ~ ~] ~ [sd ~ ~ ~]]!3
    [~ [sd ~ ~ ~] ~ [sd ~ ~ sd]]
    ~!2
    [~ [sd ~ ~ ~] ~ [sd ~ ~ ~]]!2
    ~!2
  >`)
    .velocity(`<
    0!4
    [0 [1 0 0 0] 0 [1 0 0 0]]!3
    [0 [1 0 0 0] 0 [1 0 0 0.3]]
    0!2
    [0 [1 0 0 0] 0 [1 0 0 0]]!2
    0!2
  >`)
    .gain(0.8)
    .room(0.2),

  /* @layer HAT */
  // Eighth-note hats, bars 3–12; only quarters in bars 9–10, so the middle can breathe
  s(`<
    ~!2
    [[hh ~ hh ~] [hh ~ hh ~] [hh ~ hh ~] [hh ~ hh ~]]!6
    [[hh ~ ~ ~] [hh ~ ~ ~] [hh ~ ~ ~] [hh ~ ~ ~]]!2
    [[hh ~ hh ~] [hh ~ hh ~] [hh ~ hh ~] [hh ~ hh ~]]
    [[hh ~ hh ~] [hh ~ hh ~] [hh ~ hh ~] [hh hh hh ~]]
    ~!2
  >`)
    .velocity(`<
    0!2
    [[0.75 0 0.3 0] [0.75 0 0.3 0] [0.75 0 0.3 0] [0.75 0 0.3 0]]!6
    [[0.75 0 0 0] [0.75 0 0 0] [0.75 0 0 0] [0.75 0 0 0]]!2
    [[0.75 0 0.3 0] [0.75 0 0.3 0] [0.75 0 0.3 0] [0.75 0 0.3 0]]
    [[0.75 0 0.3 0] [0.75 0 0.3 0] [0.75 0 0.3 0] [0.75 0.75 0.3 0]]
    0!2
  >`)
    .gain(0.45)
    .nudge(0.01),

  /* @layer PIANO */
  // Piano: an intro in bars 1–4, the full theme in bars 5–8, the theme lifted in bar 11, landing back on A
  note(`
    ~@4 E4@2 A4@2  C5@6 A4@2
    G4@4 E4@4  D4@4 ~@4
    ~ E4 A4 C5 B4@2 A4@2  C5@2 A4 F4 A4@4
    ~ G4 C5 E5 D5@2 C5@2  B4@2 D5 B4 E4@4
    ~@4 C5@2 A4@2  B4@6 ~@2
    ~ E4 A4 C5 E5@2 C5@2  D5@2 C5 A4 C5@4
    B4@2 D5 B4 G4@4  A4@8
  `).slow(14)
    .velocity(`
    0@4 0.44@2 0.52@2  0.47@6 0.43@2
    0.56@4 0.56@4  0.45@4 0@4
    0 0.48 0.57 0.54 0.66@2 0.65@2  0.74@2 0.61 0.51 0.54@4
    0 0.49 0.58 0.54 0.67@2 0.65@2  0.74@2 0.61 0.52 0.53@4
    0@4 0.46@2 0.52@2  0.48@6 0@2
    0 0.58 0.68 0.65 0.79@2 0.79@2  0.90@2 0.75 0.64 0.65@4
    0.74@2 0.73 0.68 0.83@4  0.47@8
  `.slow(14))
    .release(`
    0.8@4 0.5@2 0.5@2  0.5@6 0.5@2
    0.5@4 0.5@4  0.8@4 0.8@4
    0.8 0.5 0.5 0.5 0.5@2 0.5@2  0.5@2 0.5 0.5 0.5@4
    0.8 0.5 0.5 0.5 0.5@2 0.5@2  0.5@2 0.5 0.5 0.8@4
    0.8@4 0.5@2 0.5@2  0.8@6 0.8@2
    0.8 0.5 0.5 0.5 0.5@2 0.5@2  0.5@2 0.5 0.5 0.5@4
    0.5@2 0.5 0.5 0.5@4  0.8@8
  `.slow(14))
    .s("gm_piano")
    .gain(0.45)
    .room(0.35)
    .delay(0.18),

  /* @layer PAD */
  // Warm pad throughout; bars 9–10 move to F–G and it settles on Am at the end
  note(`
    [A3,C4,E4,G4]  [F3,A3,C4,E4]  [C3,E3,G3,C4]  [G3,B3,D4,E4]
    [A3,C4,E4,G4]  [F3,A3,C4,E4]  [C3,E3,G3,C4]  [G3,B3,D4,E4]
    [F3,A3,C4,E4]  [G3,B3,D4]  [A3,C4,E4,G4]  [F3,A3,C4,E4]
    [G3,B3,D4,E4]  [A3,C4,E4]
  `).slow(14)
    .velocity(`
    0.45  0.55  0.42  0.45
    0.65  0.67  0.52  0.57
    0.53  0.57  0.52  0.57
    0.66  0.42
  `.slow(14))
    .release(`
    0.12  0.12  0.12  0.12
    0.12  0.12  0.12  0.12
    0.12  0.12  0.12  0.12
    0.12  0.7
  `.slow(14))
    .s("gm_pad_warm")
    .gain(0.25)
    .room(0.55)
    .pan(0.62)
    .lpf(1800)
    .attack(0.18),

  /* @layer TEXTURE */
  // Vinyl hiss throughout, fading over bars 13–14
  s("pink")
    .hpf(1400)
    .lpf(7000)
    .gain("<0.04!12 0.025 0.012>")
    .pan(0.5),

  /* @layer FILL */
  // Fill: a snare run on the last beat of bar 10 that brings the music back
  s(`<
    ~!9
    [~ ~ ~ [sd sd sd sd]]
    ~!4
  >`)
    .velocity(`<
    0!9
    [0 0 0 [0.3 0.75 0.75 1]]
    0!4
  >`)
    .gain(0.5)
    .room(0.3)
)
