// The colours of every speed chart: a cold run is blue, a warm run is red.
const tint = (track, from, to, marker) => ({
  track: `linear-gradient(to right, rgba(${track}, 0.18), rgba(${track}, 0.05))`,
  fill: `linear-gradient(to right, rgba(${from}, 0.35), rgb(${to}))`,
  marker: `rgba(${to}, 0.95)`,
});

export const SPEED_TINTS = {
  cold: tint("50, 120, 240", "70, 140, 255", "120, 180, 255"),
  warm: tint("240, 70, 60", "250, 100, 85", "255, 150, 130"),
};
