// Ship: a skiff that hovers over the water. Without a hand at the controls it flies by itself.
interface State {
  x: number;
  y: number;
  z: number;
  yaw: number;
  speed: number;
  lean: number;
  up: number;
  idle: number;
  boost: number;
}
let state: State = { x: 6, y: 2, z: 62, yaw: 0.05, speed: 16, lean: 0, up: 0, idle: 99, boost: 0 };

function frame(dt: number): void {
  const s = state;
  if (get("ship.jump") > 0) {
    s.x = 0;
    s.z = 70;
    s.yaw = 0;
    set("ship.jump", 0);
  }
  let steer = get("input.steer"),
    thrust = get("input.thrust");
  const isBoosting = get("input.boost") > 0;
  s.idle = steer !== 0 || thrust !== 0 || isBoosting ? 0 : s.idle + dt;
  let top = 30;
  if (s.idle > 6) {
    // On its own it heads for the nearest light and bends round what is in the way.
    thrust = 0.6;
    top = 24;
    const want = Math.atan2(-(get("lights.x") - s.x), -(get("lights.z") - s.z));
    steer = clamp(-turnTo(s.yaw, want) * 1.4, -0.8, 0.8);
    for (const m of marks("solid")) {
      const dx = m.x - s.x,
        dz = m.z - s.z;
      const ahead = -sin(s.yaw) * dx - cos(s.yaw) * dz,
        aside = cos(s.yaw) * dx - sin(s.yaw) * dz;
      if (ahead > 0 && ahead < 26 && abs(aside) < m.size + 3.5) steer = aside > 0 ? -1 : 1;
    }
  }
  s.boost = ease(s.boost, isBoosting ? 1 : 0, 3, dt);
  s.speed = ease(s.speed, thrust * top + s.boost * 34, thrust === 0 && !isBoosting ? 0.5 : 1.3, dt);
  s.lean = ease(s.lean, steer, 4, dt);
  s.yaw -= s.lean * 1.35 * dt;
  s.x -= sin(s.yaw) * s.speed * dt;
  s.z -= cos(s.yaw) * s.speed * dt;
  for (const m of marks("solid")) {
    const dx = s.x - m.x,
      dz = s.z - m.z;
    const far = length(dx, 0, dz),
      space = m.size + 1.8;
    if (far < space && far > 0) {
      s.x = m.x + (dx / far) * space;
      s.z = m.z + (dz / far) * space;
      if (s.speed > 14) {
        set("camera.shake", 0.7);
        sound(70, 0.4, 0.4, "thud");
      }
      s.speed *= 0.93;
    }
  }
  // The sea has no end, but the ship turns back where there is nothing left to see.
  const out = length(s.x, 0, s.z + 70);
  if (out > 250) {
    s.x *= 250 / out;
    s.z = -70 + (s.z + 70) * (250 / out);
  }
  s.y = 1.75 + sin(time * 1.7) * 0.14 + s.boost * 0.5;
  s.up = ease(s.up, s.boost * 0.09 + thrust * 0.03, 2, dt);
  set("ship.x", s.x);
  set("ship.y", s.y);
  set("ship.z", s.z);
  set("ship.yaw", s.yaw);
  set("ship.speed", s.speed);
  set("ship.lean", s.lean);

  place(s.x, s.y, s.z, s.yaw, s.up, -s.lean * 0.5);
  surface(PANEL);
  paint(0.8, 0.8, 0.82, 0.28, 0.75);
  draw(HULL, 0, 0, -0.3, 1.5, 0.95, 6.4);
  paint(0.95, 0.33, 0.06, 0.32, 0.3);
  draw(HULL, 0, 0.17, 0.5, 0.95, 0.8, 3.6);
  surface(SMOOTH);
  paint(0.02, 0.03, 0.05, 0.06, 0.6);
  draw(HULL, 0, 0.42, -0.5, 0.66, 0.62, 1.9);
  for (let side = -1; side <= 1; side += 2) {
    surface(PANEL);
    paint(0.72, 0.73, 0.76, 0.3, 0.75);
    draw(BLADE, side * 0.5, -0.05, 0.5, side * 2.3, 0.22, 2.2, 0, 0, side * -0.18);
    paint(0.95, 0.33, 0.06, 0.32, 0.3);
    draw(BLADE, side * 0.6, 0.25, 1.9, side * 1, 0.14, 1.2, 0, 0, side * 0.85);
    paint(0.2, 0.21, 0.23, 0.35, 0.9);
    draw(HULL, side * 2.35, -0.48, 0.3, 0.5, 0.5, 3.6);
    draw(RING, side * 0.62, 0.02, 2.75, 0.62, 0.62, 0.8);
    surface(SMOOTH);
    const heat = 0.35 + abs(s.speed) / 30 + s.boost;
    paint(0.25, 0.75, 1, 0.4, 0, 9 * heat);
    draw(BALL, side * 0.62, 0.02, 2.7, 0.42, 0.42, 0.3);
    draw(HULL, side * 2.35, -0.72, 0.2, 0.14, 0.08, 2.6);
    const x = worldX(side * 0.62, 0.02, 2.9),
      y = worldY(side * 0.62, 0.02, 2.9),
      z = worldZ(side * 0.62, 0.02, 2.9);
    const back = 0.8 + heat * 2.4;
    beam(
      x,
      y,
      z,
      x + sin(s.yaw) * back,
      y - s.up * back,
      z + cos(s.yaw) * back,
      0.42,
      0.5 * heat,
      1.9 * heat,
      3 * heat,
    );
    // Spray where the ship cuts the water.
    const amount = Math.floor(clamp(abs(s.speed) / 5, 0, 12));
    for (let k = 0; k < amount; k++) {
      const age = random(),
        wide = 2.3 + age * 2.4 * (0.6 + random());
      const fx = worldX(side * wide, 0, 1.5 + age * 6),
        fz = worldZ(side * wide, 0, 1.5 + age * 6);
      const dim = 0.13 * (1 - age);
      spark(
        fx,
        0.2 + sin(age * PI) * (0.4 + abs(s.speed) * 0.03) * random() * 1.6,
        fz,
        0.25 + age * 0.8,
        dim,
        dim,
        dim,
        dim * 0.8,
      );
    }
    if (abs(s.speed) > 2)
      ripple(worldX(side * 2.35, 0, 0.5), worldZ(side * 2.35, 0, 0.5), 1.1, clamp(abs(s.speed) / 110, 0, 0.4));
  }
  light(worldX(0, 0, 4), s.y + 0.3, worldZ(0, 0, 4), 0.6, 1.9, 2.8, 14);
}
