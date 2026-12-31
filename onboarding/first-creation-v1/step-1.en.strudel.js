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
    .nudge(0.01)
)
