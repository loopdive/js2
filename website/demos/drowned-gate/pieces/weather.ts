// Weather: the sun, the haze and the sea.
interface State {
  sun: number;
}
let state: State = { sun: 8.5 };

function frame(dt: number): void {
  // The sun stands low behind the gate and hardly moves.
  set("sky.sun", state.sun + sin(time * 0.02) * 0.8);
  set("sky.turn", 8);
  set("sky.cloud", 0.48);
  set("sky.fog", 0.3);
  set("sky.rain", 0);
  set("sky.flash", 0);
  set("sea.waves", 0.25);
}
