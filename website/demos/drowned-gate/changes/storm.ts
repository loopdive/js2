// Weather: a storm at night, with lightning over the ruins.
interface State {
  sun: number;
  next: number;
  flash: number;
  dark: number;
}
let state: State = { sun: -7, next: 1.5, flash: 0, dark: 0 };

function frame(dt: number): void {
  const s = state;
  // The night falls within a few seconds, from where the sun was.
  s.sun = ease(s.sun, -7, 0.9, dt);
  s.dark = ease(s.dark, 1, 0.7, dt);
  s.next -= dt;
  if (s.next < 0) {
    s.next = 2.5 + random() * 5;
    s.flash = 1;
    sound(42, 0.8, 3.5, "thunder");
    set("bolt.x", (random() - 0.5) * 220);
    set("bolt.z", -90 - random() * 130);
    set("camera.shake", 0.25);
  }
  s.flash = ease(s.flash, 0, 5, dt);
  const flicker = s.flash * (sin(time * 70) > -0.3 ? 1 : 0.3);
  if (s.flash > 0.12) {
    // The bolt: a crooked way from the clouds down to the sea.
    let x = get("bolt.x"),
      z = get("bolt.z"),
      y = 190;
    const seed = Math.floor(get("bolt.x") * 10);
    for (let i = 0; i < 14; i++) {
      const nx = x + (pick(seed + i) - 0.5) * 26,
        nz = z + (pick(seed + i + 40) - 0.5) * 14,
        ny = y - 13.6;
      beam(x, y, z, nx, ny, nz, 1.6, 7 * flicker, 9 * flicker, 16 * flicker);
      if (i % 4 === 2)
        beam(
          nx,
          ny,
          nz,
          nx + (pick(seed + i + 80) - 0.5) * 60,
          ny - 26,
          nz,
          0.7,
          3 * flicker,
          4 * flicker,
          8 * flicker,
        );
      x = nx;
      y = ny;
      z = nz;
    }
    light(x, 12, z, 9 * flicker, 12 * flicker, 20 * flicker, 150);
    ripple(x, z, 6, 1);
  }
  set("sky.sun", s.sun);
  set("sky.turn", 8);
  set("sky.cloud", mix(0.48, 0.92, s.dark));
  set("sky.fog", mix(0.3, 0.42, s.dark));
  set("sky.rain", s.dark);
  set("sky.flash", flicker * 0.8);
  set("sky.light", 2.6);
  set("sea.waves", mix(0.25, 0.85, s.dark));
}
