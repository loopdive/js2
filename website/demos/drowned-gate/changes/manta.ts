// Ship: now a manta ray that beats its wings. It goes on from where the ship was, as fast as the ship was.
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
  beat: number;
  form: number;
}
let state: State = { x: 6, y: 2, z: 62, yaw: 0.05, speed: 16, lean: 0, up: 0, idle: 99, boost: 0, beat: 0, form: 0 };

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
  let top = 32;
  if (s.idle > 6) {
    thrust = 0.6;
    const want = Math.atan2(-(get("lights.x") - s.x), -(get("lights.z") - s.z));
    steer = clamp(-turnTo(s.yaw, want) * 1.4, -0.8, 0.8);
    for (const m of marks("solid")) {
      const dx = m.x - s.x,
        dz = m.z - s.z;
      const ahead = -sin(s.yaw) * dx - cos(s.yaw) * dz,
        aside = cos(s.yaw) * dx - sin(s.yaw) * dz;
      if (ahead > 0 && ahead < 28 && abs(aside) < m.size + 4.5) steer = aside > 0 ? -1 : 1;
    }
  }
  s.form = ease(s.form, 1, 1.6, dt);
  s.boost = ease(s.boost, isBoosting ? 1 : 0, 3, dt);
  s.speed = ease(s.speed, thrust * top + s.boost * 34, thrust === 0 && !isBoosting ? 0.5 : 1.3, dt);
  s.lean = ease(s.lean, steer, 3, dt);
  s.yaw -= s.lean * 1.3 * dt;
  s.x -= sin(s.yaw) * s.speed * dt;
  s.z -= cos(s.yaw) * s.speed * dt;
  for (const m of marks("solid")) {
    const dx = s.x - m.x,
      dz = s.z - m.z;
    const far = length(dx, 0, dz),
      space = m.size + 2.4;
    if (far < space && far > 0) {
      s.x = m.x + (dx / far) * space;
      s.z = m.z + (dz / far) * space;
      s.speed *= 0.95;
    }
  }
  const out = length(s.x, 0, s.z + 70);
  if (out > 250) {
    s.x *= 250 / out;
    s.z = -70 + (s.z + 70) * (250 / out);
  }
  s.beat += dt * (2.2 + abs(s.speed) * 0.07);
  s.y = 2.7 + sin(s.beat - 1.2) * 0.35 + s.boost * 0.8;
  set("ship.x", s.x);
  set("ship.y", s.y);
  set("ship.z", s.z);
  set("ship.yaw", s.yaw);
  set("ship.speed", s.speed);
  set("ship.lean", s.lean);

  const grow = 0.3 + 0.7 * s.form;
  place(s.x, s.y, s.z, s.yaw, sin(s.beat) * 0.05, -s.lean * 0.55, grow);
  surface(SCALE);
  const pulse = 0.5 + 0.5 * sin(time * 3);
  paint(0.03, 0.05, 0.13, 0.25, 0.35, 0.5);
  draw(HULL, 0, 0, -0.2, 2.5, 1.15, 6.2);
  for (let side = -1; side <= 1; side += 2) {
    // Each wing is five strips; every strip beats a little later than the one before.
    let x = side * 0.5,
      y = 0;
    for (let i = 0; i < 5; i++) {
      const tilt = sin(s.beat - i * 0.55) * (0.16 + i * 0.09);
      const wide = 1.15,
        deep = 4.3 - i * 0.74;
      paint(0.03, 0.05 + i * 0.012, 0.13 + i * 0.03, 0.25, 0.35, 0.5);
      draw(
        BALL,
        x + side * cos(tilt) * wide * 0.5,
        y + sin(tilt) * wide * 0.5,
        0.05 + i * 0.36,
        wide * 1.7,
        0.42 - i * 0.055,
        deep,
        0,
        0,
        side * tilt,
      );
      x += side * cos(tilt) * wide;
      y += sin(tilt) * wide;
      surface(SMOOTH);
      paint(0.35, 0.5, 1, 0.4, 0, 7 + 5 * sin(time * 4 - i));
      draw(BALL, x - side * 0.5, y + 0.14, -0.4 + i * 0.42, 0.13, 0.08, 0.7);
      surface(SCALE);
    }
    const tx = worldX(x, y, 2),
      ty = worldY(x, y, 2),
      tz = worldZ(x, y, 2);
    beam(tx, ty, tz, tx + sin(s.yaw) * s.speed * 0.22, ty, tz + cos(s.yaw) * s.speed * 0.22, 0.12, 0.8, 1.1, 3);
    if (y < -0.6 && s.speed > 3) {
      ripple(tx, tz, 1.4, 0.5);
      for (let k = 0; k < 4; k++)
        spark(
          tx + random() - 0.5,
          0.2 + random() * 0.9,
          tz + random() * 2,
          0.4 + random() * 0.5,
          0.12,
          0.13,
          0.15,
          0.1,
        );
    }
    paint(0.05, 0.08, 0.18, 0.3, 0.3);
    draw(HULL, side * 0.75, -0.1, -3, 0.35, 0.3, 1.5, side * 0.25);
  }
  // The tail follows in a long wave.
  surface(SMOOTH);
  let tailX = 0,
    tailZ = 2.7;
  for (let i = 0; i < 12; i++) {
    paint(0.03, 0.05, 0.13, 0.3, 0.3, i > 8 ? 2 + 6 * pulse : 0.2);
    draw(BALL, tailX, sin(s.beat * 0.8 - i * 0.4) * 0.05 * i, tailZ, 0.34 - i * 0.022, 0.34 - i * 0.022, 0.75);
    tailX += sin(s.beat * 0.6 - i * 0.35) * 0.1 + s.lean * 0.06;
    tailZ += 0.5;
  }
  spark(worldX(tailX, 0, tailZ), s.y, worldZ(tailX, 0, tailZ), 1.6, 0.2 * pulse, 0.35 * pulse, 1.1 * pulse);
  light(s.x, s.y - 1, s.z, 0.5, 0.9, 3, 16);
  ripple(s.x, s.z, 2, clamp(abs(s.speed) / 90, 0, 0.4));
}
