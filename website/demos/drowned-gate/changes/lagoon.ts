// Weather: a clear morning over a turquoise lagoon.
interface State {
  sun: number;
  clear: number;
}
let state: State = { sun: 34, clear: 0 };

function frame(dt: number): void {
  state.sun = ease(state.sun, 34, 0.9, dt);
  state.clear = ease(state.clear, 1, 0.8, dt);
  const c = state.clear;
  set("sky.sun", state.sun);
  set("sky.turn", mix(8, -52, c));
  set("sky.cloud", 0.42);
  set("sky.fog", mix(0.3, 0.1, c));
  set("sky.rain", 0);
  set("sky.flash", 0);
  set("sky.light", 1);
  set("sea.waves", mix(0.25, 0.32, c));
  set("sea.red", mix(0.012, 0.02, c));
  set("sea.green", mix(0.075, 0.3, c));
  set("sea.blue", mix(0.082, 0.31, c));
}
