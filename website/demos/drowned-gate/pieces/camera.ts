// Camera: follows the ship; when nobody steers, it circles slowly.
interface State {
  x: number;
  y: number;
  z: number;
  tx: number;
  ty: number;
  tz: number;
  shake: number;
  drift: number;
  begun: boolean;
}
let state: State = { x: 0, y: 8, z: 90, tx: 0, ty: 5, tz: 0, shake: 0, drift: 0, begun: false };

function frame(dt: number): void {
  const s = state;
  const x = get("ship.x"),
    y = get("ship.y"),
    z = get("ship.z"),
    yaw = get("ship.yaw"),
    speed = get("ship.speed");
  const around = yaw + get("input.look") + sin(time * 0.13) * 0.12;
  const back = 11.5 + speed * 0.05;
  if (!s.begun) {
    s.x = x + sin(around) * back;
    s.z = z + cos(around) * back;
    s.tx = x;
    s.tz = z;
    s.begun = true;
  }
  s.x = ease(s.x, x + sin(around) * back, 3.2, dt);
  s.z = ease(s.z, z + cos(around) * back, 3.2, dt);
  s.y = ease(s.y, y + 2.6 + get("input.lift") * 6, 2.4, dt);
  s.tx = ease(s.tx, x - sin(yaw) * 14, 5, dt);
  s.ty = ease(s.ty, y + 2.9, 5, dt);
  s.tz = ease(s.tz, z - cos(yaw) * 14, 5, dt);
  s.shake = max(s.shake * Math.exp(-4 * dt), get("camera.shake"));
  set("camera.shake", 0);
  const q = s.shake * 0.35;
  set("camera.x", s.x + sin(time * 47) * q);
  set("camera.y", max(0.8, s.y + sin(time * 53) * q));
  set("camera.z", s.z);
  set("camera.tx", s.tx);
  set("camera.ty", s.ty);
  set("camera.tz", s.tz);
  set("camera.angle", 58 + clamp(speed - 20, 0, 60) * 0.28);
  set("camera.roll", -get("ship.lean") * 0.05);
  set("lens.rush", clamp((speed - 34) / 40, 0, 1));
}
