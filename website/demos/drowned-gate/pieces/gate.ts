// Gate: twelve stones in a ring. Each light that is found wakes one of them; the twelfth opens the gate.
interface State {
  lit: number[];
  open: number;
}
let state: State = { lit: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], open: 0 };
const WIDE: number = 37;

function frame(dt: number): void {
  const found = get("lights.found");
  const isOpen = found >= 12;
  state.open = ease(state.open, isOpen ? 1 : 0, 0.8, dt);
  set("gate.open", state.open);
  const x = 0,
    y = 17,
    z = -172;
  for (let i = 0; i < 12; i++) {
    state.lit[i] = ease(state.lit[i]!, i < found ? 1 : 0.02, 2.5, dt);
    const lit = state.lit[i]!;
    const beat = 0.8 + 0.2 * sin(time * 2 + i);
    surface(RUNE);
    paint(0.42, 0.39, 0.35, 0.8, 0, lit * beat * 7);
    const lift = state.open * (1.2 + sin(time * 0.8 + i * 2) * 0.5);
    const angle = (i / 12) * 2 * PI + state.open * time * 0.05;
    place(x, y, z);
    draw(ARC, cos(angle + 0.26) * lift, sin(angle + 0.26) * lift, 0, WIDE, WIDE, WIDE, 0, 0, angle);
    if (lit > 0.3 && i % 3 === 0)
      light(
        x + cos(angle) * WIDE * 0.8,
        max(3, y + sin(angle) * WIDE * 0.8),
        z + 6,
        0.3 * lit,
        1.5 * lit,
        1.9 * lit,
        60,
      );
  }
  // Two old guards of stone hold the ring.
  surface(STONE);
  paint(0.45, 0.42, 0.37, 0.85);
  for (let side = -1; side <= 1; side += 2) {
    place(side * 41, 0, z);
    draw(BOX, 0, 3, 0, 13, 20, 13);
    draw(BOX, 0, 14, 0, 10.5, 6, 10.5);
    draw(BOX, -side * 1, 20, 0, 7, 8, 8);
    mark("solid", side * 41, 0, z, 9);
  }
  if (state.open > 0.02) {
    const o = state.open;
    for (let i = 0; i < 90; i++) {
      const turn = i * 2.4 + time * (0.5 + pick(i) * 0.8);
      const r = Math.sqrt(pick(i + 300)) * WIDE * 0.76;
      spark(
        x + cos(turn) * r,
        y + sin(turn) * r,
        z + sin(time + i) * 1.5,
        7 + pick(i) * 9,
        0.05 * o,
        0.3 * o,
        0.42 * o,
      );
    }
    light(x, y, z + 14, 1.2 * o, 5 * o, 6.5 * o, 130);
    beam(x, y, z, x, y + 400, z, 9 * o, 0.25 * o, 1.2 * o, 1.5 * o);
  }
}
