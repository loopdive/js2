// Dinosaur: a tyrant lizard as high as the columns wades after the ship, watches it and roars.
interface State {
  x: number;
  z: number;
  yaw: number;
  speed: number;
  stride: number;
  look: number;
  nod: number;
  jaw: number;
  roar: number;
  wait: number;
  begun: boolean;
}
let state: State = {
  x: 0,
  z: 0,
  yaw: PI,
  speed: 0,
  stride: 0,
  look: 0,
  nod: 0,
  jaw: 0,
  roar: 0,
  wait: 2.5,
  begun: false,
};
interface Joint {
  x: number;
  y: number;
  z: number;
  wide: number;
  high: number;
}
const FLOOR: number = -1.5;
const HIP: number = 8.6;

function joint(x: number, y: number, z: number, wide: number, high: number): Joint {
  return { x, y, z, wide, high };
}
function curve(a: number, b: number, c: number, d: number, t: number): number {
  return b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
}
function skin(shade: number, belly: number): void {
  paint(mix(0.115, 0.4, belly) * shade, mix(0.13, 0.33, belly) * shade, mix(0.07, 0.2, belly) * shade, 0.58);
}
/** One smooth body through all joints: long balls that overlap. Bands darken it where stripes is above 0. */
function body(list: Joint[], steps: number, stripes: number, belly: number): void {
  const last = list.length - 1;
  for (let i = 0; i < last; i++) {
    const a = list[max(0, i - 1)]!,
      b = list[i]!,
      c = list[i + 1]!,
      d = list[min(last, i + 2)]!;
    for (let k = 0; k < steps; k++) {
      const t = k / steps,
        n = t + 0.05;
      const x = curve(a.x, b.x, c.x, d.x, t),
        y = curve(a.y, b.y, c.y, d.y, t),
        z = curve(a.z, b.z, c.z, d.z, t);
      const ax = curve(a.x, b.x, c.x, d.x, n) - x,
        ay = curve(a.y, b.y, c.y, d.y, n) - y,
        az = curve(a.z, b.z, c.z, d.z, n) - z;
      const wide = mix(b.wide, c.wide, smooth(0, 1, t)),
        high = mix(b.high, c.high, smooth(0, 1, t));
      const deep = max((length(c.x - b.x, c.y - b.y, c.z - b.z) / steps) * 3.4, min(wide, high) * 1.7);
      const yaw = Math.atan2(-ax, -az),
        pitch = Math.atan2(ay, length(ax, 0, az));
      skin(1 - stripes * (0.5 + 0.5 * sin((i + t) * 5.5)), belly);
      draw(BALL, x, y, z, wide, high, deep, yaw, pitch);
    }
  }
}

function leg(side: number, turn: number, moving: number): void {
  const p = turn - Math.floor(turn),
    swing = p > 0.6;
  const u = swing ? (p - 0.6) / 0.4 : p / 0.6;
  const reach = 3.3 * moving,
    lift = swing ? sin(u * PI) * 2.9 * moving : 0;
  const fz = (swing ? mix(reach, -reach, smooth(0, 1, u)) : mix(-reach, reach, u)) - 0.9 + (1 - moving) * side * 1.1;
  const fx = side * 1.75,
    fy = FLOOR + 0.35 + lift,
    curl = lift * 0.3;
  // Ankle behind the toes; the knee bends forward where thigh and shin meet.
  const kx = side * 2.05,
    hy = HIP - 0.5,
    ay = fy + 2.5,
    az = fz + 1.5 + curl * 0.5;
  const dy = ay - hy,
    dz = az,
    far = min(length(0, dy, dz), 8.5),
    half = far / 2;
  const out = Math.sqrt(4.45 * 4.45 - half * half);
  const ky = hy + dy / 2 + (dz / far) * out,
    kz = dz / 2 + (dy / far) * out;
  body(
    [
      joint(side * 1.35, hy + 0.7, 0.5, 2.6, 3.6),
      joint(side * 1.75, mix(hy, ky, 0.4), kz * 0.4, 2.35, 3.3),
      joint(kx, ky, kz, 1.45, 1.75),
      joint(kx, mix(ky, ay, 0.35), mix(kz, az, 0.35) + 0.2, 1.3, 1.65),
      joint(fx, ay, az, 0.85, 0.95),
      joint(fx, fy + 0.4, fz + 0.3, 0.9, 0.8),
      joint(fx, fy, fz, 1.1, 0.7),
    ],
    7,
    0.25,
    0,
  );
  for (let toe = -1; toe <= 1; toe++) {
    const tx = fx + toe * 0.95,
      tz = fz - 1.75 + abs(toe) * 0.45,
      ty = fy - 0.1 - curl;
    skin(0.8, 0);
    body(
      [
        joint(fx + toe * 0.3, fy, fz, 0.8, 0.7),
        joint(mix(fx, tx, 0.7), fy + 0.12, mix(fz, tz, 0.6), 0.62, 0.6),
        joint(tx, ty, tz, 0.5, 0.46),
      ],
      2,
      0,
      0,
    );
    paint(0.05, 0.045, 0.04, 0.25);
    draw(CONE, tx, ty - 0.08, tz - 0.45, 0.36, 1.1, 0.36, 0, -PI / 2 - 0.35, 0);
  }
}

function head(jaw: number): void {
  // Upper skull, long snout, ridges over the eyes.
  body(
    [
      joint(0, 0.1, 0.9, 1.9, 2.3),
      joint(0, 0.35, -0.5, 2.5, 2.35),
      joint(0, 0.28, -1.7, 2.05, 2.15),
      joint(0, 0.24, -3.1, 1.6, 1.9),
      joint(0, 0.1, -4.2, 1.4, 1.5),
      joint(0, -0.05, -4.7, 1.05, 0.95),
    ],
    7,
    0.2,
    0,
  );
  for (let i = 0; i < 7; i++) {
    skin(0.55, 0);
    draw(ROCK, (pick(i + 60) - 0.5) * 0.5, 1.28 - i * 0.05, -1.3 - i * 0.48, 0.55, 0.4, 0.6, pick(i) * 6);
  }
  const drop = sin(jaw),
    ahead = cos(jaw);
  body(
    [
      joint(0, -0.75, 0.3, 1.9, 1.3),
      joint(0, -0.95 - drop * 1.2, -0.3 - ahead * 1.2, 1.6, 0.85),
      joint(0, -0.95 - drop * 2.9, -0.3 - ahead * 2.9, 1.2, 0.62),
      joint(0, -0.88 - drop * 4, -0.3 - ahead * 4, 0.85, 0.5),
    ],
    6,
    0,
    0.35,
  );
  surface(SMOOTH);
  paint(0.32, 0.035, 0.03, 0.28);
  draw(BALL, 0, -0.62 - drop * 2, -0.3 - ahead * 2, 0.95, 0.34, 3.2, 0, -jaw);
  draw(BALL, 0, -0.5, -2.2, 1.15, 0.5, 4);
  for (let side = -1; side <= 1; side += 2) {
    for (let i = 0; i < 10; i++) {
      const z = -1.4 - i * 0.35,
        edge = mix(0.8, 0.42, i / 9),
        long = 0.42 + 0.34 * pick(i + 80);
      paint(0.78, 0.7, 0.52, 0.25);
      draw(CONE, side * edge, -0.55 - long * 0.42, z, 0.19, long, 0.24, 0, PI, side * 0.12);
      if (i < 9) {
        const l = 1.1 + i * 0.32;
        draw(
          CONE,
          side * mix(0.62, 0.36, i / 8),
          -0.6 - drop * l,
          -0.4 - ahead * l,
          0.16,
          long * 0.85,
          0.2,
          0,
          -jaw,
          side * 0.1,
        );
      }
    }
    paint(0.02, 0.02, 0.015, 0.4);
    draw(BALL, side * 0.46, 0.42, -4.6, 0.24, 0.2, 0.36);
    draw(BALL, side * 1.0, 0.72, -1.4, 0.4, 0.62, 0.8);
    paint(1, 0.5, 0.06, 0.12, 0, 5);
    draw(BALL, side * 1.09, 0.72, -1.48, 0.34, 0.42, 0.46);
    paint(0, 0, 0, 0.1);
    draw(BALL, side * 1.2, 0.72, -1.52, 0.16, 0.4, 0.12);
    surface(SKIN);
    skin(0.6, 0);
    draw(BALL, side * 0.9, 1.14, -1.35, 0.72, 0.5, 1.7, side * 0.18, -0.12);
    skin(0.9, 0);
    draw(BALL, side * 0.98, -0.35, 0.05, 0.75, 1.9, 1.5);
    surface(SMOOTH);
  }
  surface(SKIN);
}

function frame(dt: number): void {
  const s = state;
  const sx = get("ship.x"),
    sy = get("ship.y"),
    sz = get("ship.z"),
    way = get("ship.yaw");
  if (!s.begun) {
    s.begun = true;
    s.x = clamp(sx - sin(way) * 46, -8, 8);
    s.z = clamp(sz - cos(way) * 46, -135, 45);
    s.yaw = Math.atan2(s.x - sx, s.z - sz);
    say("Something is wading through the temple");
  }
  const far = length(sx - s.x, 0, sz - s.z),
    toShip = Math.atan2(s.x - sx, s.z - sz);
  // It follows, runs when the ship gets away, and stops in front of it.
  const aim = s.roar > 0 ? 0 : far < 21 ? 0 : far > 55 ? 16 : 5.5;
  s.speed = ease(s.speed, aim, 1.6, dt);
  s.yaw += clamp(turnTo(s.yaw, toShip), -1, 1) * dt * (0.35 + s.speed * 0.09);
  s.x -= sin(s.yaw) * s.speed * dt;
  s.z -= cos(s.yaw) * s.speed * dt;
  for (const m of marks("solid")) {
    const dx = s.x - m.x,
      dz = s.z - m.z,
      d = length(dx, 0, dz),
      room = m.size + 3.6;
    if (d > 0.8 && d < room && m.size !== 2.9) {
      s.x += (dx / d) * (room - d) * min(1, dt * 5);
      s.z += (dz / d) * (room - d) * min(1, dt * 5);
    }
  }
  const before = Math.floor(s.stride * 2 + 0.1);
  s.stride += dt * (s.speed / 11);
  const moving = clamp(s.speed / 4, 0, 1),
    near = clamp(1.2 - far / 75, 0, 1);
  s.wait -= dt;
  if (s.wait < 0 && far < 70) {
    s.wait = 9 + random() * 7;
    s.roar = 2.6;
    sound(41, 0.8, 2.8, "whale");
    sound(30, 0.7, 2.6, "thunder");
  }
  s.roar = max(0, s.roar - dt);
  const loud = smooth(0, 0.5, s.roar) * smooth(2.6, 2.1, s.roar);
  s.jaw = ease(s.jaw, 0.1 + 0.04 * sin(time * 1.3) + loud * (0.72 + 0.05 * sin(time * 31)), 9, dt);
  s.look = ease(s.look, clamp(turnTo(s.yaw, toShip), -1.1, 1.1), 2.5, dt);
  s.nod = ease(s.nod, loud * 0.28 + (1 - loud) * clamp((sy - 10) / max(12, far), -0.42, 0.2), 3, dt);
  if (loud > 0.3) set("camera.shake", max(get("camera.shake"), loud * near * 0.5));

  const step = s.stride * 2 * PI,
    bob = abs(sin(step)) * 0.4 * moving + sin(time * 1.1) * 0.07,
    roll = sin(step) * 0.05 * moving;
  place(s.x, bob, s.z, s.yaw, 0, roll);
  surface(SKIN);
  const lx = -sin(s.look),
    sway = sin(step) * 0.35 * moving,
    rear = loud * 0.8;
  const spine: Joint[] = [];
  for (let i = 0; i < 6; i++) {
    const back = 1 - i / 6,
      wave = sin(time * 0.9 + step * 0.5 - back * 2.6) * back * back * (1.6 + moving);
    spine.push(
      joint(
        wave,
        HIP + 0.3 - back * back * 1.8 + sin(time * 0.7 - back * 2) * back * 0.4,
        2.2 + back * 13.5,
        0.22 + (1 - back) * 2.7,
        0.25 + (1 - back) * 3.1,
      ),
    );
  }
  spine.push(
    joint(0, HIP + 0.5, 0.6, 3.7, 4.5),
    joint(-sway * 0.5, HIP + 0.55, -2.4, 3.9, 4.7),
    joint(-sway, HIP + 1.1 + rear * 0.3, -5, 3.3, 3.9),
    joint(lx * 0.7 - sway, HIP + 2.7 + rear * 0.7, -7, 2.3, 2.9),
    joint(lx * 1.9, HIP + 4.1 + rear, -8.3, 1.95, 2.5),
    joint(lx * 2.9, HIP + 4.7 + rear, -9.5, 1.9, 2.3),
  );
  body(spine, 9, 0.5, 0);
  // Ridge of bony plates from the neck to the tail.
  for (let i = 0; i < spine.length - 1; i++)
    for (let k = 0; k < 3; k++) {
      const a = spine[i]!,
        b = spine[i + 1]!,
        t = k / 3,
        tall = 0.3 + 0.75 * sin(PI * clamp((i + t) / 11, 0, 1));
      skin(0.45, 0);
      draw(
        CONE,
        mix(a.x, b.x, t),
        mix(a.y + a.high * 0.49, b.y + b.high * 0.49, t) + tall * 0.3,
        mix(a.z, b.z, t),
        0.3,
        tall * 1.3,
        0.95,
        0,
        -0.45,
        0,
      );
    }
  for (let side = -1; side <= 1; side += 2) {
    leg(side, s.stride + (side > 0 ? 0.5 : 0), moving);
    const g = sin(time * 1.7 + side) * 0.12 - loud * 0.3,
      ax = side * 1.55 - sway,
      ay = HIP - 0.3;
    body(
      [
        joint(ax, ay + 0.4, -5.2, 0.95, 1.1),
        joint(ax + side * 0.3, ay - 0.75, -4.9, 0.62, 0.72),
        joint(ax + side * 0.1, ay - 1.25 - g, -6, 0.42, 0.42),
      ],
      4,
      0.2,
      0,
    );
    paint(0.05, 0.045, 0.04, 0.25);
    for (let c = -1; c <= 1; c += 2)
      draw(CONE, ax + side * 0.1 + c * 0.14, ay - 1.45 - g, -6.3, 0.16, 0.62, 0.16, 0, -2.4, 0);
    surface(SKIN);
    // Water round the legs, and a splash with every step.
    const wx = worldX(side * 1.8, 0, 0),
      wz = worldZ(side * 1.8, 0, 0);
    ripple(wx, wz, 2.4, 0.05 + s.speed * 0.02);
    if (Math.floor(s.stride * 2 + 0.1) !== before && (before % 2 === 0) === side > 0) {
      const hx = worldX(side * 1.8, 0, -4),
        hz = worldZ(side * 1.8, 0, -4);
      ripple(hx, hz, 4.5, 0.9);
      sound(33, 0.5 * near + 0.05, 0.6, "thud");
      set("camera.shake", max(get("camera.shake"), near * 0.4));
    }
    const land = (s.stride + (side > 0 ? 0.5 : 0)) % 1;
    if (moving > 0.3 && land < 0.25)
      for (let k = 0; k < 16; k++) {
        const a = pick(k + 20) * 2 * PI,
          q = land * 4,
          r = 0.8 + q * (1.5 + pick(k) * 2.5),
          up = (2 + pick(k + 40) * 3.5) * q * (1 - q) * 3;
        spark(
          worldX(side * 1.8, 0, -3.6) + cos(a) * r,
          up,
          worldZ(side * 1.8, 0, -3.6) + sin(a) * r,
          0.9 + q * 1.4,
          0.2,
          0.2,
          0.2,
          0.16 * (1 - q),
        );
      }
  }
  mark("solid", s.x, 0, s.z, 2.9);
  // The head has its own place at the end of the neck.
  const hx = worldX(lx * 3.1, HIP + 5 + rear, -10.1),
    hy = worldY(lx * 3.1, HIP + 5 + rear, -10.1),
    hz = worldZ(lx * 3.1, HIP + 5 + rear, -10.1);
  place(hx, hy, hz, s.yaw + s.look, s.nod + sin(step * 2) * 0.03 * moving, roll, 1.12);
  head(s.jaw);
  for (let side = -1; side <= 1; side += 2)
    spark(
      worldX(side * 1.35, 0.72, -1.6),
      worldY(side * 1.35, 0.72, -1.6),
      worldZ(side * 1.35, 0.72, -1.6),
      1.5,
      0.3,
      0.13,
      0.015,
    );
  light(worldX(0, -5, -7), worldY(0, -5, -7), worldZ(0, -5, -7), 1.5, 1.15, 0.75, 30);
  if (loud > 0.2)
    for (let k = 0; k < 14; k++) {
      const q = (time * 1.4 + pick(k)) % 1,
        l = -4.5 - q * 9,
        r = q * 2.6;
      spark(
        worldX((pick(k + 5) - 0.5) * r, -1.2 + (pick(k + 9) - 0.5) * r, l),
        worldY(0, -1.2 + (pick(k + 9) - 0.5) * r, l),
        worldZ((pick(k + 5) - 0.5) * r, 0, l),
        0.8 + q * 3,
        0.12,
        0.115,
        0.11,
        0.06 * loud * (1 - q),
      );
    }
}
