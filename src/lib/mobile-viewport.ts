// The widest iPhone is 440 CSS px in portrait (17 Pro Max / 16 Pro Max, 1320
// physical / DPR 3), so 460 clears the whole phone range with room to spare
// while handing everything above it — tablets, split-screen panes, narrow
// desktop windows — the studio layout, which is what those widths can hold.
export const MOBILE_VIEWPORT_QUERY = '(max-width: 460px)';
