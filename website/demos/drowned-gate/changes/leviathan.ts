// Leviathan: a giant of the deep that swims through the air between the columns and dives back into the sea.
interface State {
  way: number;
  calls: number;
}
let state: State = { way: 2.2, calls: 2 };
const JOINTS: number = 46;

function wayX(t: number): number {
  return sin(t) * 44 + sin(t * 2.3) * 8;
}
function wayY(t: number): number {
  return 15 + sin(t * 3) * 21;
}
function wayZ(t: number): number {
  return -62 + cos(t) * 78;
}

function frame(dt: number): void {
  state.way += dt * 0.2;
  state.calls -= dt;
  if (state.calls < 0) {
    state.calls = 11 + random() * 8;
    sound(74, 0.7, 5, "whale");
  }
  surface(SCALE);
  for (let i = 0; i < JOINTS; i++) {
    const t = state.way - i * 0.042;
    const x = wayX(t),
      y = wayY(t),
      z = wayZ(t);
    const ax = wayX(t + 0.02) - x,
      ay = wayY(t + 0.02) - y,
      az = wayZ(t + 0.02) - z;
    const yaw = Math.atan2(-ax, -az),
      pitch = Math.atan2(ay, length(ax, 0, az));
    const s = i / JOINTS;
    const thick = i === 0 ? 4.6 : 6.2 * Math.pow(sin(PI * clamp(0.16 + s * 0.84, 0, 1)), 0.7) + 0.5;
    const pulse = 0.35 + 0.65 * Math.pow(0.5 + 0.5 * sin(time * 2.4 - i * 0.5), 3);
    place(x, y, z, yaw, pitch, sin(time + i * 0.1) * 0.12);
    paint(0.03, 0.055, 0.075, 0.36, 0.3, pulse * 0.9);
    draw(HULL, 0, 0, 0.8, thick * 1.12, thick * 0.96, 13);
    // Plates along the back, and a line of lights along each side.
    paint(0.05, 0.12, 0.16, 0.3, 0.3);
    if (i > 1 && i < JOINTS - 4) draw(BLADE, 0, thick * 0.32, 0.4, thick * 0.55, 0.35, 3.4, 0, 0, PI / 2);
    surface(SMOOTH);
    paint(0.2, 0.9, 0.8, 0.4, 0, 6 * pulse);
    for (let side = -1; side <= 1; side += 2) {
      draw(BALL, side * thick * 0.47, 0.35, 0, 0.42, 0.42, 1.5);
      spark(
        worldX(side * thick * 0.5, 0.35, 0),
        worldY(side * thick * 0.5, 0.35, 0),
        worldZ(side * thick * 0.5, 0.35, 0),
        2.6,
        0.02 * pulse,
        0.26 * pulse,
        0.24 * pulse,
      );
    }
    surface(SCALE);
    if (i === 7 || i === 15 || i === 25) {
      const beat = sin(time * 1.5 - i * 0.2) * 0.42;
      const wide = i === 7 ? 17 : 9;
      paint(0.035, 0.1, 0.12, 0.35, 0.2, 0.5);
      for (let side = -1; side <= 1; side += 2)
        draw(BLADE, side * thick * 0.35, 0, 0, side * wide, 0.7, wide * 0.42, 0, 0, side * beat);
    }
    if (i === 0) {
      paint(0.04, 0.1, 0.14, 0.3, 0.3, 0.3);
      draw(HULL, 0, 0.5, -3.4, 5.6, 4.2, 12);
      draw(HULL, 0, -1.3, -2.6, 4.8, 2, 9.5, 0, -0.16 - 0.1 * sin(time * 0.9), 0);
      surface(SMOOTH);
      for (let side = -1; side <= 1; side += 2) {
        paint(1, 0.62, 0.15, 0.3, 0, 13);
        draw(BALL, side * 2.15, 1.05, -4.2, 0.7, 0.55, 1);
        paint(0.1, 0.2, 0.22, 0.4, 0.2);
        draw(CONE, side * 1.9, 3, 0.5, 0.9, 6, 0.9, 0, 1.15, side * 0.5);
        spark(
          worldX(side * 2.4, 1.05, -4.4),
          worldY(side * 2.4, 1.05, -4.4),
          worldZ(side * 2.4, 1.05, -4.4),
          3,
          0.7,
          0.35,
          0.06,
        );
      }
      light(x, y - 3, z, 0.4, 3.2, 3, 48);
      surface(SCALE);
    }
    // Where it breaks the surface, water flies.
    if (abs(y) < thick * 0.6) {
      ripple(x, z, thick * 0.9, 0.55);
      for (let k = 0; k < 7; k++) {
        const a = random() * 2 * PI,
          r = thick * (0.5 + random() * 0.6),
          up = random();
        spark(x + cos(a) * r, up * up * 7, z + sin(a) * r, 0.7 + random() * 1.4, 0.2, 0.22, 0.24, 0.18);
      }
    } else if (i % 5 === 0 && y > 3)
      spark(
        x + (random() - 0.5) * thick,
        y - thick * 0.5 - random() * 6,
        z + (random() - 0.5) * thick,
        0.35,
        0.2,
        0.5,
        0.55,
        0.1,
      );
    if (i % 9 === 4) light(x, y, z, 0.1, 1.4 * pulse, 1.3 * pulse, 32);
  }
}
