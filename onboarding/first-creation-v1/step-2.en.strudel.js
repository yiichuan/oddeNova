// BPM: 108 | 4/4
setcpm(27)

stack(
  /* @layer KICK */
  // Kick: lands on beat one, with answers on the back half of two and on three
  s(`<
    [[bd ~ ~ ~] [~ ~ bd ~] [~ ~ bd ~] ~]
    [[bd ~ ~ ~] [~ ~ bd ~] [~ ~ bd ~] [~ ~ bd ~]]
    [[bd ~ ~ ~] [~ ~ bd ~] [~ ~ bd ~] ~]
    [[bd ~ ~ ~] [~ ~ bd ~] [~ ~ bd ~] [~ ~ bd ~]]
  >`)
    .velocity(`<
    [[1 0 0 0] [0 0 0.75 0] [0 0 1 0] 0]
    [[1 0 0 0] [0 0 0.75 0] [0 0 1 0] [0 0 0.75 0]]
    [[1 0 0 0] [0 0 0.75 0] [0 0 1 0] 0]
    [[1 0 0 0] [0 0 0.75 0] [0 0 1 0] [0 0 0.75 0]]
  >`)
    .gain(0.9),

  /* @layer SNARE */
  // Snare on beats two and four, with a ghost note closing bar 4
  s(`<
    [~ [sd ~ ~ ~] ~ [sd ~ ~ ~]]!3
    [~ [sd ~ ~ ~] ~ [sd ~ ~ sd]]
  >`)
    .velocity(`<
    [0 [1 0 0 0] 0 [1 0 0 0]]!3
    [0 [1 0 0 0] 0 [1 0 0 0.3]]
  >`)
    .gain(0.8)
    .room(0.2),

  /* @layer HAT */
  // Eighth-note hats, light on the offbeats and a touch behind the grid
  s(`<
    [[hh ~ hh ~] [hh ~ hh ~] [hh ~ hh ~] [hh ~ hh ~]]!4
  >`)
    .velocity(`<
    [[0.75 0 0.3 0] [0.75 0 0.3 0] [0.75 0 0.3 0] [0.75 0 0.3 0]]!4
  >`)
    .gain(0.45)
    .nudge(0.01),

  /* @layer PIANO */
  // A-minor piano melody, one four-bar phrase that comes to rest on the fifth, E
  note(`
    ~ E4 A4 C5 B4@2 A4@2  C5@2 A4 F4 A4@4
    ~ G4 C5 E5 D5@2 C5@2  B4@2 D5 B4 E4@4
  `).slow(4)
    .velocity(`
    0 0.57 0.70 0.66 0.80@2 0.78@2  0.90@2 0.73 0.63 0.67@4
    0 0.59 0.70 0.68 0.79@2 0.79@2  0.90@2 0.75 0.65 0.66@4
  `.slow(4))
    .release(`
    0.8 0.5 0.5 0.5 0.5@2 0.5@2  0.5@2 0.5 0.5 0.5@4
    0.8 0.5 0.5 0.5 0.5@2 0.5@2  0.5@2 0.5 0.5 0.8@4
  `.slow(4))
    .s("gm_piano")
    .gain(0.45)
    .room(0.35)
)
