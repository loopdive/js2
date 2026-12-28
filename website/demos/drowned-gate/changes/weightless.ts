// Ruins: the stones have lost their weight. They rise out of the sea and turn in the air.
interface State {
  seed: number;
  age: number;
}
let state: State = { seed: 3, age: 0 };

/** How far stone i has risen; each one breaks loose at its own moment. */
function lift(i: number): number {
  return smooth(0, 7, state.age - pick(i + 60) * 5);
}
/** Like place, but the stone floats. */
function float(i: number, x: number, y: number, z: number, yaw: number, pitch: number = 0, roll: number = 0): void {
  const up = lift(i);
  if (up > 0.02 && up < 0.98) {
    // Water runs off while it rises.
    for (let k = 0; k < 5; k++)
      spark(
        x + (random() - 0.5) * 5,
        random() * up * 16,
        z + (random() - 0.5) * 5,
        0.5 + random() * 0.6,
        0.13,
        0.14,
        0.15,
        0.12,
      );
    ripple(x, z, 4, 0.35);
  }
  if (up > 0.5 && random() > 0.8) ripple(x + (random() - 0.5) * 4, z + (random() - 0.5) * 4, 0.6, 0.35);
  place(
    x,
    y + up * (7 + pick(i + 61) * 20 + sin(time * 0.5 + i) * 1.3),
    z,
    yaw + up * time * (pick(i + 62) - 0.5) * 0.16,
    pitch + up * (pick(i + 63) - 0.5) * 0.7 + up * sin(time * 0.3 + i) * 0.05,
    roll + up * (pick(i + 64) - 0.5) * 0.7,
  );
}

function stone(i: number): void {
  const shade = 0.75 + pick(i) * 0.3;
  paint(0.55 * shade, 0.5 * shade, 0.43 * shade, 0.82);
}

function column(i: number, x: number, z: number, high: number, wide: number, isWhole: boolean): void {
  stone(i);
  float(i, x, -3, z, pick(i + 7) * 6, (pick(i + 3) - 0.5) * 0.07, (pick(i + 5) - 0.5) * 0.07);
  draw(BOX, 0, 1.6, 0, wide * 1.7, 3.6, wide * 1.7);
  draw(CYLINDER, 0, 3.7, 0, wide * 1.45, 0.8, wide * 1.45);
  draw(isWhole ? COLUMN : STUMP, 0, 3.9 + high / 2, 0, wide, high, wide);
  if (isWhole) {
    draw(CYLINDER, 0, 4.2 + high, 0, wide * 1.35, 0.7, wide * 1.35);
    draw(BOX, 0, 5 + high, 0, wide * 1.75, 1, wide * 1.75);
  }
  if (state.age < 5) mark("solid", x, 0, z, wide * 0.8);
}

function frame(dt: number): void {
  state.age += dt;
  surface(STONE);
  for (let row = 0; row < 9; row++) {
    const z = 40 - row * 22;
    for (let side = -1; side <= 1; side += 2) {
      const i = row * 2 + (side > 0 ? 1 : 0) + state.seed * 31;
      const isWhole = pick(i) > 0.3;
      const high = isWhole ? 17 : 5 + pick(i + 9) * 9;
      column(i, side * 19, z, high, 3, isWhole);
      if (isWhole && pick(i + 1) > 0.52) {
        // A beam of stone still lies on two of them.
        stone(i + 40);
        float(i + 40, side * 19, 20.6, z - 11, 0);
        draw(BOX, 0, 0, 0, 3.6, 2.4, 26);
      }
    }
  }
  // Outer columns, lost in the haze.
  for (let k = 0; k < 22; k++) {
    const i = k + 200 + state.seed * 17;
    const side = k % 2 === 0 ? -1 : 1;
    column(
      i,
      side * (46 + pick(i) * 60),
      30 - pick(i + 1) * 230,
      8 + pick(i + 2) * 24,
      2.4 + pick(i + 3) * 2.4,
      pick(i + 4) > 0.55,
    );
  }
  // Fallen shafts, half under water.
  for (let k = 0; k < 9; k++) {
    const i = k + 300 + state.seed * 13;
    stone(i);
    const side = pick(i + 6) > 0.5 ? 1 : -1;
    float(i, side * (11 + pick(i) * 26), -0.1 + pick(i + 1) * 0.5, 25 - k * 21, pick(i + 2) * 6);
    draw(STUMP, 0, 0, 0, 2.8, 11 + pick(i + 3) * 6, 2.8, 0, PI / 2 - 0.12, 0);
  }
  // Arches across the avenue.
  for (let k = 0; k < 2; k++) {
    const z = -26 - k * 66;
    stone(k + 400);
    float(k + 400, 0, 13, z, 0);
    draw(ARCH, 0, 0, 0, 27, 27, 27);
    for (let side = -1; side <= 1; side += 2) {
      stone(k * 2 + side + 420);
      draw(BOX, side * 12.2, -7.5, 0, 3.6, 17, 5.4);
      draw(BOX, side * 12.2, 0.4, 0, 4.4, 1, 6.2);
      if (state.age < 5) mark("solid", side * 12.2, 0, z, 3);
    }
  }
  // Rocks.
  for (let k = 0; k < 30; k++) {
    const i = k + 500 + state.seed * 11;
    const angle = pick(i) * 2 * PI;
    const far = 60 + pick(i + 1) * 170;
    const size = 5 + pick(i + 2) * pick(i + 3) * 46;
    const x = sin(angle) * far,
      z = cos(angle) * far - 70;
    if (abs(x) < 34 + size) continue;
    const shade = 0.6 + pick(i + 4) * 0.3;
    paint(0.36 * shade, 0.34 * shade, 0.33 * shade, 0.9);
    float(i, x, -size * 0.12, z, pick(i + 5) * 6);
    draw(ROCK, 0, 0, 0, size, size * (0.5 + pick(i + 6) * 0.9), size * (0.7 + pick(i + 7) * 0.5));
    if (state.age < 5) mark("solid", x, 0, z, size * 0.42);
  }
}
