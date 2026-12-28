// Lights: twelve drifting lights to find. Touch one to gather it.
interface Drop {
  x: number;
  y: number;
  z: number;
  isFree: boolean;
  pull: number;
}
interface State {
  found: number;
  drops: Drop[];
  rest: number;
}
let state: State = { found: 0, drops: [{ x: 0, y: 3, z: -18, isFree: true, pull: 0 }], rest: 0 };

function scatter(): void {
  state.drops = [];
  for (let i = 0; i < 12; i++) {
    const z = -14 - i * 12;
    state.drops.push({
      x: i === 0 ? 0 : sin(i * 2.1) * (i % 3 === 0 ? 34 : 9),
      y: 2.6 + pick(i) * 1.6,
      z,
      isFree: true,
      pull: 0,
    });
  }
}

function frame(dt: number): void {
  if (state.drops.length < 12) {
    scatter();
    goal("Gather the twelve lights to open the gate");
  }
  const sx = get("ship.x"),
    sy = get("ship.y"),
    sz = get("ship.z");
  let nearest = 1e9;
  for (let i = 0; i < state.drops.length; i++) {
    const drop = state.drops[i]!;
    if (!drop.isFree) continue;
    const y = drop.y + sin(time * 1.3 + i) * 0.5;
    const dx = sx - drop.x,
      dy = sy - y,
      dz = sz - drop.z;
    const far = length(dx, dy, dz);
    if (far < 13) {
      drop.x += (dx / far) * 16 * dt;
      drop.z += (dz / far) * 16 * dt;
    }
    if (far < 3.4) {
      drop.isFree = false;
      state.found++;
      sound(392 * Math.pow(2, [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24, 28][(state.found - 1) % 12]! / 12), 0.35, 2.2);
      ripple(drop.x, drop.z, 5, 1.6);
      set("camera.shake", 0.35);
      if (state.found === 12) {
        goal("The gate is open. Fly through it");
        sound(98, 0.6, 5, "choir");
      } else goal(state.found + " of 12 lights");
      continue;
    }
    if (far < nearest) {
      nearest = far;
      set("lights.x", drop.x);
      set("lights.z", drop.z);
    }
    surface(SMOOTH);
    paint(0.35, 0.9, 1, 0.3, 0, 14);
    place(drop.x, y, drop.z, time + i);
    draw(CRYSTAL, 0, 0, 0, 0.55, 1.1, 0.55);
    spark(drop.x, y, drop.z, 5.5, 0.06, 0.35, 0.45);
    for (let k = 0; k < 5; k++) {
      const a = time * 1.6 + k * 1.26 + i;
      spark(drop.x + cos(a) * 1.4, y + sin(a * 1.7) * 0.9, drop.z + sin(a) * 1.4, 0.35, 0.4, 1.6, 2);
    }
    if (far < 90) light(drop.x, y, drop.z, 0.35, 2.2, 2.8, 17);
    if (pick(Math.floor(time * 2) + i) > 0.7) ripple(drop.x, drop.z, 1.2, 0.05);
  }
  if (state.found >= 12) {
    set("lights.x", 0);
    set("lights.z", -190);
    if (sz < -174 && abs(sx) < 26) {
      state.found = 0;
      scatter();
      set("ship.jump", 1);
      sound(196, 0.5, 4, "choir");
      goal("You are back at the start. The lights are scattered again");
    }
  }
  set("lights.found", state.found);
}
