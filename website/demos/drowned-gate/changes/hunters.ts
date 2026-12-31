// Hunters: drones that chase the ship. Click or press F to fire at them.
interface Hunter {
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  wait: number;
}
interface Shot {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  left: number;
  isMine: boolean;
}
interface Bit {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  left: number;
  size: number;
}
interface State {
  hunters: Hunter[];
  shots: Shot[];
  bits: Bit[];
  next: number;
  heat: number;
  downed: number;
  side: number;
}
let state: State = { hunters: [], shots: [], bits: [], next: 0.5, heat: 0, downed: 0, side: 1 };

function burst(x: number, y: number, z: number): void {
  for (let i = 0; i < 46; i++) {
    const a = random() * 2 * PI,
      up = random() * 1.6 - 0.3,
      fast = 5 + random() * 19;
    state.bits.push({
      x,
      y,
      z,
      vx: cos(a) * fast,
      vy: up * 13,
      vz: sin(a) * fast,
      left: 0.5 + random() * 1.1,
      size: 0.15 + random() * 0.5,
    });
  }
  ripple(x, z, 7, 1.5);
  sound(55, 0.8, 1.6, "thud");
  set("camera.shake", 0.8);
}

function frame(dt: number): void {
  const s = state;
  const x = get("ship.x"),
    y = get("ship.y"),
    z = get("ship.z"),
    yaw = get("ship.yaw"),
    speed = get("ship.speed");
  s.next -= dt;
  if (s.next < 0 && s.hunters.length < 6) {
    s.next = 1.6;
    const a = yaw + (random() - 0.5) * 1.5;
    s.hunters.push({ x: x - sin(a) * 95, y: 14, z: z - cos(a) * 95, vx: 0, vz: 0, wait: 2 + random() * 2 });
  }
  s.heat -= dt;
  // On its own the ship fires at what it has in front of it.
  let aim = -1;
  let best = 75;
  for (let i = 0; i < s.hunters.length; i++) {
    const h = s.hunters[i]!;
    const far = length(h.x - x, 0, h.z - z);
    const ahead = (-(h.x - x) * sin(yaw) - (h.z - z) * cos(yaw)) / max(far, 1);
    if (ahead > 0.82 && far < best) {
      best = far;
      aim = i;
    }
  }
  const isFiring = get("input.fire") > 0 || (get("input.hands") === 0 && aim >= 0);
  if (isFiring && s.heat < 0) {
    s.heat = 0.13;
    s.side = -s.side;
    place(x, y, z, yaw);
    const fx = worldX(s.side * 2.35, -0.3, -2),
      fz = worldZ(s.side * 2.35, -0.3, -2);
    let dx = -sin(yaw),
      dy = 0.01,
      dz = -cos(yaw);
    if (aim >= 0) {
      const h = s.hunters[aim]!;
      const l = length(h.x - fx, h.y - y, h.z - fz);
      dx = (h.x - fx) / l;
      dy = (h.y - y) / l;
      dz = (h.z - fz) / l;
    }
    s.shots.push({ x: fx, y: y - 0.3, z: fz, vx: dx * 150, vy: dy * 150, vz: dz * 150, left: 1.1, isMine: true });
    sound(620, 0.12, 0.16, "zap");
  }
  for (let i = s.hunters.length - 1; i >= 0; i--) {
    const h = s.hunters[i]!;
    const dx = x - h.x,
      dz = z - h.z,
      far = length(dx, 0, dz);
    const pull = far > 32 ? 24 : -9;
    // They circle, each its own way round.
    const round = i % 2 === 0 ? 13 : -13;
    h.vx = ease(h.vx, (dx / far) * pull - (dz / far) * round - sin(yaw) * speed * 0.9, 1.3, dt);
    h.vz = ease(h.vz, (dz / far) * pull + (dx / far) * round - cos(yaw) * speed * 0.9, 1.3, dt);
    h.x += h.vx * dt;
    h.z += h.vz * dt;
    h.y = ease(h.y, 4.4 + sin(time * 1.4 + i * 2) * 1.6, 1.2, dt);
    h.wait -= dt;
    if (h.wait < 0 && far < 80) {
      h.wait = 1.6 + random() * 2;
      const l = length(dx, y - h.y, dz);
      s.shots.push({
        x: h.x,
        y: h.y,
        z: h.z,
        vx: (dx / l) * 52 - sin(yaw) * speed * 0.7,
        vy: ((y - h.y) / l) * 52,
        vz: (dz / l) * 52 - cos(yaw) * speed * 0.7,
        left: 2.2,
        isMine: false,
      });
      sound(210, 0.1, 0.25, "zap");
    }
    const face = Math.atan2(-dx, -dz);
    place(h.x, h.y, h.z, face, 0.1, h.vx * 0.012, 1.45);
    surface(PANEL);
    paint(0.05, 0.05, 0.06, 0.3, 0.85);
    draw(BALL, 0, 0, 0, 1.5, 1.1, 1.8);
    for (let k = 0; k < 3; k++) {
      const a = time * 1.5 + (k * 2 * PI) / 3;
      draw(BLADE, cos(a) * 0.5, sin(a) * 0.5, 0.3, 1.7, 0.16, 1.3, 0, 0, a);
    }
    paint(0.12, 0.12, 0.14, 0.25, 0.9);
    draw(RING, 0, 0, 0.2, 2.5, 2.5, 0.5, 0, 0, time);
    surface(SMOOTH);
    const angry = h.wait < 0.5 ? 26 : 11;
    paint(1, 0.09, 0.03, 0.4, 0, angry);
    draw(BALL, 0, 0, -0.75, 0.62, 0.62, 0.5);
    spark(h.x + (dx / far) * 1.4, h.y, h.z + (dz / far) * 1.4, 2.6, 0.9, 0.06, 0.02);
    light(h.x, h.y - 1, h.z, 2.6, 0.22, 0.08, 17);
    if (random() > 0.75) ripple(h.x, h.z, 1.8, 0.1);
  }
  for (let i = s.shots.length - 1; i >= 0; i--) {
    const b = s.shots[i]!;
    b.x += b.vx * dt;
    b.y += b.vy * dt;
    b.z += b.vz * dt;
    b.left -= dt;
    let isGone = b.left < 0 || b.y < 0;
    if (b.y < 0) ripple(b.x, b.z, 1.4, 0.7);
    const k = b.isMine ? 0.035 : 0.06;
    if (b.isMine) beam(b.x, b.y, b.z, b.x - b.vx * k, b.y - b.vy * k, b.z - b.vz * k, 0.24, 1.2, 6, 9);
    else beam(b.x, b.y, b.z, b.x - b.vx * k, b.y - b.vy * k, b.z - b.vz * k, 0.34, 11, 1.4, 0.4);
    if (b.isMine) {
      for (let j = s.hunters.length - 1; j >= 0 && !isGone; j--) {
        const h = s.hunters[j]!;
        if (length(h.x - b.x, h.y - b.y, h.z - b.z) > 3) continue;
        burst(h.x, h.y, h.z);
        s.hunters.splice(j, 1);
        s.downed++;
        goal(s.downed + (s.downed === 1 ? " hunter down" : " hunters down"));
        isGone = true;
      }
    } else if (!isGone && length(x - b.x, y - b.y, z - b.z) < 2) {
      isGone = true;
      set("camera.shake", 1);
      sound(90, 0.5, 0.5, "thud");
      for (let n = 0; n < 12; n++)
        s.bits.push({
          x: b.x,
          y: b.y,
          z: b.z,
          vx: (random() - 0.5) * 18,
          vy: random() * 9,
          vz: (random() - 0.5) * 18,
          left: 0.5,
          size: 0.2,
        });
    }
    if (isGone) s.shots.splice(i, 1);
  }
  for (let i = s.bits.length - 1; i >= 0; i--) {
    const b = s.bits[i]!;
    b.left -= dt;
    b.vy -= 15 * dt;
    b.x += b.vx * dt;
    b.y += b.vy * dt;
    b.z += b.vz * dt;
    if (b.left < 0 || b.y < 0) {
      if (b.y < 0) ripple(b.x, b.z, 0.7, 0.25);
      s.bits.splice(i, 1);
      continue;
    }
    const hot = min(b.left * 2, 1);
    spark(b.x, b.y, b.z, b.size * (1 + hot), 4 * hot, 1.3 * hot * hot, 0.25 * hot);
    if (i % 3 === 0) spark(b.x, b.y, b.z, b.size * 5, 0.05 * hot, 0.03 * hot, 0.025 * hot, 0.16 * hot);
    if (i % 16 === 0) light(b.x, b.y, b.z, 4 * hot, 1.6 * hot, 0.4 * hot, 24);
  }
}
