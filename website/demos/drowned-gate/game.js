// The running game: a few WebAssembly modules, each one piece. It lives in a worker, so a piece that never ends can't
// stop the page.
import { splitValueBridge } from "../../../src/runtime/value-bridge.ts";
import { carried, LISTS } from "./kit.js";

const PER = { things: 21, sparks: 9, beams: 18, lights: 9, ripples: 9, marks: 5 };
/** What the engine takes of each entry. */
const TAKEN = { sparks: 8, beams: 10, lights: 7, ripples: 4 };
const MOST = { things: 6000, sparks: 6000, beams: 600, lights: 200, ripples: 400, marks: 3000 };
const SHAPE_COUNT = 13;

/** One piece at work. */
class Piece {
  names = [];
  kinds = [];

  constructor(id, module) {
    this.id = id;
    const { exports } = new WebAssembly.Instance(module, {});
    // Texts need the bridge. Numbers don't, and thousands of them are read for each frame.
    const { _thing, _other } = exports;
    this.call = { ...exports, ...splitValueBridge(exports, true).wrapped, _thing, _other };
    this.call._start(1 + Math.floor(Math.random() * 2e9));
  }

  step(dt, time, world, marks) {
    const { call } = this;
    for (let i = 0; i < this.names.length; i++) call._give(i, world.get(this.names[i]) ?? 0);
    for (let k = 0; k < this.kinds.length; k++) {
      const seen = marks.get(this.kinds[k]) ?? [];
      call._markCount(k, seen.length);
      seen.forEach(([x, y, z, size], i) => call._markAt(k, i, x, y, z, size));
    }
    call._step(dt, time);
    // A name that is new to the piece has read 0 in this first frame.
    while (this.names.length < call._slotCount()) this.names.push(call._slotName(this.names.length));
    while (this.kinds.length < call._kindCount()) this.kinds.push(call._kindName(this.kinds.length));
    this.names.forEach((name, i) => {
      const value = call._told(i);
      // NaN stands for a value that was not set in this frame.
      if (Number.isFinite(value)) world.set(name, value);
    });
  }

  list(number, name) {
    const { call } = this;
    const count = Math.min(call._size(number) / PER[name], MOST[name]);
    const taken = TAKEN[name] ?? PER[name];
    const out = new Float32Array(count * taken);
    for (let i = 0; i < count; i++)
      for (let k = 0; k < taken; k++)
        out[i * taken + k] = number ? call._other(number, i * PER[name] + k) : call._thing(i * PER[name] + k);
    return out;
  }
}

export class Game {
  pieces = new Map();
  world = new Map();
  marks = new Map();
  time = 0;

  /**
   * Puts a new module in the place of the piece `id`, or removes it when there is none. It goes on with the state of
   * the old one, `saved` or `values`. It is tried first: what fails here never becomes part of the game.
   */
  swap({ id, module, saved, values, order }) {
    if (!module) return { removed: this.pieces.delete(id) };
    const old = this.pieces.get(id);
    const next = new Piece(id, module);
    const before = saved ?? (old ? JSON.parse(old.call._save()) : undefined);
    const first = JSON.parse(next.call._save());
    const start = { ...(before ? carried(first, before) : first), ...values };
    next.call._load(JSON.stringify(start));
    // Learns its names and kinds, then runs some frames on a copy of the world.
    const world = new Map(this.world);
    for (let i = 0; i < 12; i++) next.step(1 / 60, this.time + i / 60, world, this.marks);
    const numbers = next.list(0, "things");
    if (numbers.some((n) => Number.isNaN(n))) throw new Error("It draws a thing at a place that is not a number (NaN)");
    next.call._text();
    next.call._load(JSON.stringify(start));
    this.pieces.set(id, next);
    if (order) this.pieces = new Map([...this.pieces].sort(([a], [b]) => order.indexOf(a) - order.indexOf(b)));
    const kept = before
      ? Object.keys(first).filter((name) => name in before && typeof before[name] === typeof first[name])
      : [];
    return { kept, all: Object.keys(first) };
  }

  states() {
    return Object.fromEntries([...this.pieces].map(([id, { call }]) => [id, JSON.parse(call._save())]));
  }

  frame(dt, input) {
    const began = performance.now();
    for (const [name, value] of Object.entries(input)) this.world.set(`input.${name}`, value);
    this.time += dt;
    const gathered = Object.fromEntries(LISTS.map((name) => [name, []]));
    const marks = new Map();
    const said = [];
    const failed = [];
    const costs = {};
    for (const piece of [...this.pieces.values()]) {
      const from = performance.now();
      try {
        piece.step(dt, this.time, this.world, this.marks);
        LISTS.forEach((name, number) => gathered[name].push(piece.list(number, name)));
        const own = gathered.marks.pop();
        for (let i = 0; i < own.length; i += 5) {
          const kind = piece.kinds[own[i]];
          if (!marks.has(kind)) marks.set(kind, []);
          marks.get(kind).push([own[i + 1], own[i + 2], own[i + 3], own[i + 4]]);
        }
        if (piece.call._said()) said.push(...piece.call._text().split("\n"));
      } catch (error) {
        this.pieces.delete(piece.id);
        failed.push({ id: piece.id, message: String(error?.message ?? error) });
      }
      costs[piece.id] = performance.now() - from;
    }
    this.marks = marks;
    const joined = (parts) => {
      const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
      parts.reduce((at, p) => (out.set(p, at), at + p.length), 0);
      return out;
    };
    // The engine draws all things of one shape at once.
    const raw = joined(gathered.things);
    const count = raw.length / PER.things;
    const counts = Array(SHAPE_COUNT).fill(0);
    for (let i = 0; i < count; i++) counts[Math.min(SHAPE_COUNT - 1, Math.max(0, raw[i * 21] | 0))]++;
    const starts = counts.map((_, i) => counts.slice(0, i).reduce((a, b) => a + b, 0));
    const next = [...starts];
    const things = new Float32Array(count * 20);
    for (let i = 0; i < count; i++)
      things.set(
        raw.subarray(i * 21 + 1, i * 21 + 21),
        next[Math.min(SHAPE_COUNT - 1, Math.max(0, raw[i * 21] | 0))]++ * 20,
      );
    return {
      scene: {
        things,
        starts,
        counts,
        sparks: joined(gathered.sparks),
        beams: joined(gathered.beams),
        lights: joined(gathered.lights),
        ripples: joined(gathered.ripples),
      },
      world: { ...Object.fromEntries(this.world), time: this.time },
      said,
      failed,
      costs,
      took: performance.now() - began,
    };
  }
}
