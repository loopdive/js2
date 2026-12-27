// usage: node capture.mjs <out prefix> acorn=<file> | rows=<from>-<to>
// Records the columns in front of and behind every call of dropDeadCode in real builds.
import fs from "node:fs";
import { compileMulti } from "../../../src/test262/test262-prepared-entry.ts";
import { provingOutcome, provingPrograms } from "../../../tests/helpers/prepared-proving-programs.ts";
import type { PackedFunction } from "../../../src/ir/packed/packed-function.ts";
import { CHANGED, COLUMNS, ROW_WORDS, type Columns } from "./layout.ts";

class Words {
  at = new Int32Array(1 << 16);
  length = 0;
  add(words: ArrayLike<number>, count = words.length): void {
    while (this.length + count > this.at.length) {
      const larger = new Int32Array(this.at.length * 2);
      larger.set(this.at);
      this.at = larger;
    }
    for (let i = 0; i < count; i++) this.at[this.length++] = words[i]!;
  }
}
const recorder = () =>
  Object.fromEntries(COLUMNS.map((c) => [c, new Words()])) as Record<(typeof COLUMNS)[number], Words>;
let before = recorder(),
  after = recorder(),
  dropped = new Words(),
  ms = 0,
  calls = 0;
const partBases = new Map<object, { base: number; parts: any }>();
let partCount = 0;

function add(to: typeof before, packed: PackedFunction, sources: Map<object, number>, changed: number): void {
  const n = packed.part.length;
  const known = partBases.get(packed.parts)!;
  const row = [
    to.part.length,
    n,
    to.operands.length,
    packed.operands.length,
    to.firsts.length,
    packed.firsts.length,
    to.blockFirst.length,
    packed.blocks.length,
    to.targets.length,
    0,
    packed.valueRange,
    changed,
  ];
  to.part.add(packed.part.at.subarray(0, n).map((p) => (p < 0 ? p : p + known.base)));
  for (const c of ["result", "uses", "useCount", "buffers", "bufferCount", "next"] as const) to[c].add(packed[c].at, n);
  to.alloc.add(packed.sources.map(({ alloc }) => (alloc as number | undefined) ?? -1));
  to.operands.add(packed.operands.at, packed.operands.length);
  to.firsts.add(packed.firsts.at, packed.firsts.length);
  const start = to.targets.length;
  for (const block of packed.blocks) {
    to.blockFirst.add([block.first]);
    to.blockUses.add([block.uses]);
    to.blockUseCount.add([block.useCount]);
    to.blockTargets.add([to.targets.length - start]);
    to.blockTargetCount.add([block.targets.length]);
    to.blockSource.add([sources.get(block)!]);
    to.targets.add(block.targets);
  }
  row[9] = to.targets.length - start;
  to.functions.add(row);
}
(globalThis as any).__DEAD_CODE = (packed: PackedFunction, registry: any, run: any): boolean => {
  if (!partBases.has(packed.parts)) partBases.set(packed.parts, { base: -1, parts: packed.parts });
  const known = partBases.get(packed.parts)!;
  // Parts are only added while a program is built, so room for many keeps the numbers apart.
  if (known.base < 0) {
    known.base = partCount;
    partCount += 1 << 17;
  }
  const sources = new Map(packed.blocks.map((b, i) => [b, i]));
  add(before, packed, sources, 0);
  const gone: number[] = [];
  const spy = {
    retire(id: number) {
      gone.push(id);
      registry?.retire(id);
    },
  };
  const t = performance.now();
  const changed = run(packed, spy);
  ms += performance.now() - t;
  calls++;
  add(after, packed, sources, changed ? 1 : 0);
  dropped.add([gone.length, ...gone]);
  return changed;
};

const [out, what] = process.argv.slice(2) as [string, string];
const t0 = performance.now();
if (what.startsWith("acorn=")) {
  const text = fs.readFileSync(what.slice(6), "utf8");
  const result = await compileMulti({ "m.mjs": text }, "m.mjs", {
    allowJs: true,
    target: "standalone",
    unsupportedCode: "throw",
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  } as any);
  if (!result.success) throw new Error(JSON.stringify(result.errors.slice(0, 3)));
} else {
  const [from, to] = what.slice(5).split("-").map(Number) as [number, number];
  for (let row = from; row < Math.min(to, provingPrograms.length); row++) await provingOutcome(provingPrograms[row]!);
}
const wall = performance.now() - t0;
const flags = new Int32Array(partCount);
for (const { base, parts } of partBases.values()) {
  if (parts.flags.length > 1 << 17) throw new Error("too many parts");
  flags.set(parts.flags.at.subarray(0, parts.flags.length), base);
}
before.flags.add(flags);
const list = (r: typeof before, names: readonly (typeof COLUMNS)[number][]) =>
  names.map((c) => r[c].at.subarray(0, r[c].length));
const file = (name: string, columns: Int32Array[]) => {
  const head = new Int32Array(1 + columns.length);
  head[0] = columns.length;
  columns.forEach((c, i) => (head[i + 1] = c.length));
  const fd = fs.openSync(`${out}.${name}`, "w");
  for (const part of [head, ...columns]) fs.writeSync(fd, Buffer.from(part.buffer, part.byteOffset, part.byteLength));
  fs.closeSync(fd);
};
file("in", list(before, COLUMNS));
file("want", [...list(after, CHANGED), dropped.at.subarray(0, dropped.length)]);
console.log(
  JSON.stringify({
    what,
    seconds: +(wall / 1000).toFixed(1),
    deadCodeMs: +ms.toFixed(1),
    calls,
    instructions: before.part.length,
    blocks: before.blockFirst.length,
    operands: before.operands.length,
    retired: dropped.length - calls,
    changed: [...Array(calls).keys()].filter((i) => after.functions.at[i * ROW_WORDS + 11]).length,
  }),
);
