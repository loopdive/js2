// What every piece of the game is written with. The page puts this text in front of a piece and compiles both with
// js2, so a piece is a WebAssembly module without a single import: it draws by filling lists of numbers.
export const SHAPES = [
  "BOX",
  "BALL",
  "CYLINDER",
  "CONE",
  "COLUMN",
  "STUMP",
  "ROCK",
  "ARC",
  "ARCH",
  "CRYSTAL",
  "HULL",
  "BLADE",
  "RING",
];
export const SURFACES = ["SMOOTH", "STONE", "PANEL", "RUNE", "SCALE", "SKIN"];
export const LISTS = ["things", "sparks", "beams", "lights", "ripples", "marks"];

const names = (list) => list.map((name, i) => `const ${name}: number = ${i};`).join(" ");

const KIT = `
${names(SHAPES)}
${names(SURFACES)}
const _things: number[] = [], _sparks: number[] = [], _beams: number[] = [], _lights: number[] = [], _ripples: number[] = [], _marks: number[] = [];
let _thingN: number = 0, _sparkN: number = 0, _beamN: number = 0, _lightN: number = 0, _rippleN: number = 0, _markN: number = 0;
let time: number = 0;
let _seed: number = 1;
const PI: number = Math.PI;
function sin(a: number): number { return Math.sin(a); }
function cos(a: number): number { return Math.cos(a); }
function abs(a: number): number { return Math.abs(a); }
function min(a: number, b: number): number { return a < b ? a : b; }
function max(a: number, b: number): number { return a > b ? a : b; }
function clamp(v: number, low: number, high: number): number { return v < low ? low : v > high ? high : v; }
function mix(a: number, b: number, t: number): number { return a + (b - a) * t; }
function smooth(low: number, high: number, v: number): number { const t = clamp((v - low) / (high - low), 0, 1); return t * t * (3 - 2 * t); }
function length(x: number, y: number, z: number): number { return Math.sqrt(x * x + y * y + z * z); }
/** Goes from a towards b, the faster the larger rate is, equally fast at every frame rate. */
function ease(a: number, b: number, rate: number, dt: number): number { return b + (a - b) * Math.exp(-rate * dt); }
/** The shorter way round from angle a to angle b. */
function turnTo(a: number, b: number): number { let d = (b - a) % (2 * PI); if (d > PI) d -= 2 * PI; if (d < -PI) d += 2 * PI; return d; }
function random(): number { _seed = (_seed * 16807) % 2147483647; return _seed / 2147483647; }
/** Always the same number from 0 to 1 for the same i. */
function pick(i: number): number { const v = Math.sin(i * 127.1 + 11.7) * 43758.5453; return v - Math.floor(v); }

// Values that all pieces share, by name.
const _slots = new Map<string, number>();
const _nameList: string[] = [];
const _values: number[] = [];
const _wrote: number[] = [];
function _slot(name: string): number {
  const found = _slots.get(name);
  if (found !== undefined) return found;
  const slot = _nameList.length;
  _slots.set(name, slot); _nameList.push(name); _values.push(0); _wrote.push(0);
  return slot;
}
function get(name: string): number { return _values[_slot(name)]!; }
function set(name: string, value: number): void { const s = _slot(name); _values[s] = value; _wrote[s] = 1; }

// Places that all pieces share for one frame, by kind.
interface Mark { x: number; y: number; z: number; size: number }
const _seenKinds: string[] = [];
const _seen: Mark[][] = [];
function _kind(kind: string): number {
  for (let i = 0; i < _seenKinds.length; i++) if (_seenKinds[i] === kind) return i;
  _seenKinds.push(kind); _seen.push([]);
  return _seenKinds.length - 1;
}
function marks(kind: string): Mark[] { return _seen[_kind(kind)]!; }
function mark(kind: string, x: number, y: number, z: number, size: number): void {
  const at = _markN; _markN += 5;
  while (_marks.length < _markN) _marks.push(0);
  _marks[at] = _kind(kind); _marks[at + 1] = x; _marks[at + 2] = y; _marks[at + 3] = z; _marks[at + 4] = size;
}

// The place and the paint of what is drawn next.
let _a: number = 1, _b: number = 0, _c: number = 0, _d: number = 0, _e: number = 1, _f: number = 0, _g: number = 0, _h: number = 0, _i: number = 1;
let _x: number = 0, _y: number = 0, _z: number = 0;
let _red: number = 0.6, _green: number = 0.6, _blue: number = 0.6, _rough: number = 0.6, _metal: number = 0, _glow: number = 0, _surface: number = 0;
function place(x: number, y: number, z: number, yaw: number = 0, pitch: number = 0, roll: number = 0, scale: number = 1): void {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch), cr = Math.cos(roll), sr = Math.sin(roll);
  _a = (cy * cr + sy * sp * sr) * scale; _b = (-cy * sr + sy * sp * cr) * scale; _c = sy * cp * scale;
  _d = cp * sr * scale; _e = cp * cr * scale; _f = -sp * scale;
  _g = (-sy * cr + cy * sp * sr) * scale; _h = (sy * sr + cy * sp * cr) * scale; _i = cy * cp * scale;
  _x = x; _y = y; _z = z;
}
function home(): void { place(0, 0, 0); }
function paint(red: number, green: number, blue: number, rough: number = 0.6, metal: number = 0, glow: number = 0): void {
  _red = red; _green = green; _blue = blue; _rough = rough; _metal = metal; _glow = glow;
}
function surface(kind: number): void { _surface = kind; }
function draw(shape: number, x: number, y: number, z: number, wide: number, high: number, deep: number, yaw: number = 0, pitch: number = 0, roll: number = 0): void {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch), cr = Math.cos(roll), sr = Math.sin(roll);
  const a = (cy * cr + sy * sp * sr) * wide, b = (-cy * sr + sy * sp * cr) * high, c = sy * cp * deep;
  const d = cp * sr * wide, e = cp * cr * high, f = -sp * deep;
  const g = (-sy * cr + cy * sp * sr) * wide, h = (sy * sr + cy * sp * cr) * high, i = cy * cp * deep;
  const n = _thingN; _thingN += 21;
  const t = _things;
  while (t.length < _thingN) t.push(0);
  t[n] = shape;
  t[n + 1] = _a * a + _b * d + _c * g; t[n + 2] = _a * b + _b * e + _c * h; t[n + 3] = _a * c + _b * f + _c * i; t[n + 4] = _a * x + _b * y + _c * z + _x;
  t[n + 5] = _d * a + _e * d + _f * g; t[n + 6] = _d * b + _e * e + _f * h; t[n + 7] = _d * c + _e * f + _f * i; t[n + 8] = _d * x + _e * y + _f * z + _y;
  t[n + 9] = _g * a + _h * d + _i * g; t[n + 10] = _g * b + _h * e + _i * h; t[n + 11] = _g * c + _h * f + _i * i; t[n + 12] = _g * x + _h * y + _i * z + _z;
  t[n + 13] = _red; t[n + 14] = _green; t[n + 15] = _blue; t[n + 16] = _glow;
  t[n + 17] = _rough; t[n + 18] = _metal; t[n + 19] = _surface; t[n + 20] = 0;
}
function _put(list: number[], at: number, a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number): void {
  while (list.length < at + 9) list.push(0);
  list[at] = a; list[at + 1] = b; list[at + 2] = c; list[at + 3] = d; list[at + 4] = e; list[at + 5] = f; list[at + 6] = g; list[at + 7] = h; list[at + 8] = i;
}
/** Where a place next to the last place(...) is in the world. */
function worldX(x: number, y: number, z: number): number { return _a * x + _b * y + _c * z + _x; }
function worldY(x: number, y: number, z: number): number { return _d * x + _e * y + _f * z + _y; }
function worldZ(x: number, y: number, z: number): number { return _g * x + _h * y + _i * z + _z; }
function spark(x: number, y: number, z: number, size: number, red: number, green: number, blue: number, cover: number = 0): void { _put(_sparks, _sparkN, x, y, z, size, red, green, blue, cover, 0); _sparkN += 9; }
function beam(x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, width: number, red: number, green: number, blue: number): void {
  _put(_beams, _beamN, x1, y1, z1, x2, y2, z2, width, red, green); _beamN += 9; _put(_beams, _beamN, blue, 0, 0, 0, 0, 0, 0, 0, 0); _beamN += 9;
}
function light(x: number, y: number, z: number, red: number, green: number, blue: number, reach: number): void { _put(_lights, _lightN, x, y, z, red, green, blue, reach, 0, 0); _lightN += 9; }
function ripple(x: number, z: number, size: number, strength: number): void { _put(_ripples, _rippleN, x, z, size, strength, 0, 0, 0, 0, 0); _rippleN += 9; }

let _texts: string[] = [];
function say(text: string): void { _texts.push("say|" + text); }
function goal(text: string): void { _texts.push("goal|" + text); }
function sound(pitch: number, volume: number = 0.3, seconds: number = 0.6, kind: string = "bell"): void { _texts.push("sound|" + pitch + "|" + volume + "|" + seconds + "|" + kind); }
`;

const ENDING = `
export function _start(seed: number): void { _seed = 1 + (seed % 2147483000); }
export function _step(dt: number, now: number): void {
  time = now; _thingN = 0; _sparkN = 0; _beamN = 0; _lightN = 0; _rippleN = 0; _markN = 0;
  for (let i = 0; i < _wrote.length; i++) _wrote[i] = 0;
  _surface = 0; paint(0.6, 0.6, 0.6); home();
  frame(dt);
}
export function _size(list: number): number { return list === 0 ? _thingN : list === 1 ? _sparkN : list === 2 ? _beamN : list === 3 ? _lightN : list === 4 ? _rippleN : _markN; }
export function _thing(i: number): number { return _things[i]!; }
export function _other(list: number, i: number): number { return list === 1 ? _sparks[i]! : list === 2 ? _beams[i]! : list === 3 ? _lights[i]! : list === 4 ? _ripples[i]! : _marks[i]!; }
export function _slotCount(): number { return _nameList.length; }
export function _slotName(i: number): string { return _nameList[i]!; }
export function _give(i: number, value: number): void { _values[i] = value; }
export function _told(i: number): number { return _wrote[i] === 1 ? _values[i]! : NaN; }
export function _kindCount(): number { return _seenKinds.length; }
export function _kindName(i: number): string { return _seenKinds[i]!; }
export function _markCount(kind: number, count: number): void { const list = _seen[kind]!; while (list.length > count) list.pop(); while (list.length < count) list.push({ x: 0, y: 0, z: 0, size: 0 }); }
export function _markAt(kind: number, i: number, x: number, y: number, z: number, size: number): void { const m = _seen[kind]![i]!; m.x = x; m.y = y; m.z = z; m.size = size; }
export function _said(): number { return _texts.length; }
export function _text(): string { const all = _texts.join("\\n"); _texts = []; return all; }
export function _save(): string { return JSON.stringify(state); }
export function _load(text: string): void { state = JSON.parse(text) as State; }
`;

const KIT_LINES = KIT.split("\n").length;

/** The module's source, and which line of the piece one of its lines is. */
export function whole(piece) {
  const count = piece.split("\n").length;
  const lineOf = (line) => (line > KIT_LINES && line <= KIT_LINES + count ? line - KIT_LINES : undefined);
  return { source: `${KIT}\n${piece}\n${ENDING}`, lineOf };
}

/** What the new version of a piece goes on with: each value whose name and type stay. */
export function carried(fresh, old) {
  if (typeof fresh === "number" || typeof fresh === "string" || typeof fresh === "boolean")
    return typeof old === typeof fresh ? old : fresh;
  if (Array.isArray(fresh)) {
    if (!Array.isArray(old) || old.length === 0) return fresh;
    // An empty first list says nothing about its entries: then the old ones are taken as they are.
    const model = fresh[0];
    if (model === undefined) return old;
    if (old.some((entry) => typeof entry !== typeof model)) return fresh;
    return old.map((entry) => carried(model, entry));
  }
  if (fresh === null || typeof fresh !== "object" || old === null || typeof old !== "object") return fresh;
  return Object.fromEntries(
    Object.entries(fresh).map(([name, value]) => [name, name in old ? carried(value, old[name]) : value]),
  );
}
