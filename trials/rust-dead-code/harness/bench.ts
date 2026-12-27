// usage: node bench.mjs <prefix> <mode> <rounds>   modes: today, flat, wasm=<file>, each=<file>, copy=<file>, threads=<file>,<n>, scan=<file>, scan
import fs from "node:fs";
import { Worker } from "node:worker_threads";
import { dropDeadCode } from "../../../src/ir/passes/dead-code.ts";
import { PackedFunction } from "../../../src/ir/packed/packed-function.ts";
import { FlatDeadCode } from "./flat-dead-code.ts";
import { CHANGED, COLUMNS, ROW, ROW_WORDS, scratchWords, type Columns } from "./layout.ts";

const [prefix, modeText, roundsText] = process.argv.slice(2) as [string, string, string];
const [mode, argument = ""] = modeText.split("=") as [string, string?];
const rounds = +roundsText;
function read(name: string): Int32Array[] {
  const bytes = fs.readFileSync(`${prefix}.${name}`);
  const words = new Int32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  let at = 1 + words[0]!;
  return Array.from({ length: words[0]! }, (_, i) => words.slice(at, (at += words[i + 1]!)));
}
const columnsOf = (list: Int32Array[]) => Object.fromEntries(COLUMNS.map((c, i) => [c, list[i]!])) as Columns;
const kept = columnsOf(read("in"));
const want = read("want");
const F = kept.functions;
const rows = F.length / ROW_WORDS;

/** The same comparison as in `core/src/bin/bench.rs`. */
function check(m: Columns, dropped: Int32Array): void {
  const same = (what: string, row: number, a: Int32Array, ai: number, b: Int32Array, bi: number, n: number) => {
    for (let k = 0; k < n; k++) if (a[ai + k] !== b[bi + k]) throw new Error(`${what} differs in function ${row}`);
  };
  const W = Object.fromEntries(CHANGED.map((c, i) => [c, want[i]!])) as Columns;
  let list = 0;
  for (let row = 0; row < rows; row++) {
    const at = (columns: Columns, key: keyof typeof ROW) => columns.functions[row * ROW_WORDS + ROW[key]]!;
    if (at(m, "blockCount") !== at(W, "blockCount") || at(m, "changed") !== at(W, "changed"))
      throw new Error(`row ${row}`);
    for (const c of ["part", "next"] as const)
      same(c, row, m[c], at(kept, "instrs"), W[c], at(W, "instrs"), at(kept, "instrCount"));
    same("firsts", row, m.firsts, at(kept, "firsts"), W.firsts, at(W, "firsts"), at(kept, "firstCount"));
    for (const c of [
      "blockFirst",
      "blockUses",
      "blockUseCount",
      "blockTargets",
      "blockTargetCount",
      "blockSource",
    ] as const)
      same(c, row, m[c], at(kept, "blocks"), W[c], at(W, "blocks"), at(W, "blockCount"));
    same("targets", row, m.targets, at(kept, "targets"), W.targets, at(W, "targets"), at(W, "targetCount"));
    const count = want[CHANGED.length]![list]! + 1;
    same("dropped", row, dropped, at(kept, "instrs") + row, want[CHANGED.length]!, list, count);
    list += count;
  }
}
function report(name: string, times: number[]): void {
  const sorted = [...times].sort((a, b) => a - b);
  console.log(
    `${name}: first ${times[0]!.toFixed(3)} median ${sorted[sorted.length >> 1]!.toFixed(3)} least ${sorted[0]!.toFixed(3)} ms`,
  );
}

/** All columns behind each other in `buffer` from `from` on, each at a multiple of 16. */
function place(buffer: ArrayBufferLike, from: number): { m: Columns; pointers: number[]; end: number } {
  let at = from;
  const pointers: number[] = [];
  const list = COLUMNS.map((c) => {
    at = (at + 15) & ~15;
    pointers.push(at);
    const view = new Int32Array(buffer, at, kept[c].length);
    view.set(kept[c]);
    at += view.byteLength;
    return view;
  });
  return { m: columnsOf(list), pointers, end: (at + 15) & ~15 };
}
const reset = (m: Columns) => {
  for (const c of CHANGED) m[c].set(kept[c]);
};
const bytesOf = COLUMNS.reduce((sum, c) => sum + kept[c].byteLength + 16, 0);
const droppedWords = kept.part.length + rows;
const times: number[] = [];

/** `PackedFunction` as the compiler has it, filled from the columns. */
function asToday(row: number, parts: any): PackedFunction {
  const at = (key: keyof typeof ROW) => F[row * ROW_WORDS + ROW[key]]!;
  const packed = new PackedFunction({ name: `f${row}` } as any, parts);
  const fill = (words: any, column: Int32Array, start: number, count: number) => {
    // As large as pushing makes them.
    let room = 64;
    while (room < count) room *= 2;
    words.at = new Int32Array(room);
    words.at.set(column.subarray(start, start + count));
    words.length = count;
  };
  for (const c of ["part", "result", "uses", "useCount", "buffers", "bufferCount", "next"] as const)
    fill(packed[c], kept[c], at("instrs"), at("instrCount"));
  fill(packed.operands, kept.operands, at("operands"), at("operandCount"));
  fill(packed.firsts, kept.firsts, at("firsts"), at("firstCount"));
  packed.valueRange = at("valueRange");
  for (let i = 0; i < at("instrCount"); i++) {
    const alloc = kept.alloc[at("instrs") + i]!;
    packed.sources.push({ kind: "x", result: null, resultType: null, alloc: alloc < 0 ? undefined : alloc } as any);
  }
  for (let b = at("blocks"); b < at("blocks") + at("blockCount"); b++) {
    const start = at("targets") + kept.blockTargets[b]!;
    packed.blocks.push({
      source: kept.blockSource[b] as any,
      first: kept.blockFirst[b]!,
      terminator: undefined as any,
      uses: kept.blockUses[b]!,
      useCount: kept.blockUseCount[b]!,
      targets: [...kept.targets.subarray(start, start + kept.blockTargetCount[b]!)],
    });
  }
  return packed;
}
/** Back into columns, to compare. */
function fromToday(all: PackedFunction[], changed: boolean[], gone: number[][]): void {
  const { m } = place(new ArrayBuffer(bytesOf + 64), 0);
  const dropped = new Int32Array(droppedWords);
  all.forEach((packed, row) => {
    const at = (key: keyof typeof ROW) => F[row * ROW_WORDS + ROW[key]]!;
    m.part.set(packed.part.at.subarray(0, packed.part.length), at("instrs"));
    m.next.set(packed.next.at.subarray(0, packed.next.length), at("instrs"));
    m.firsts.set(packed.firsts.at.subarray(0, packed.firsts.length), at("firsts"));
    let targets = 0;
    packed.blocks.forEach((block, b) => {
      const p = at("blocks") + b;
      m.blockFirst[p] = block.first;
      m.blockUses[p] = block.uses;
      m.blockUseCount[p] = block.useCount;
      m.blockTargets[p] = targets;
      m.blockTargetCount[p] = block.targets.length;
      m.blockSource[p] = block.source as any;
      for (const target of block.targets) m.targets[at("targets") + targets++] = target;
    });
    m.functions[row * ROW_WORDS + ROW.blockCount] = packed.blocks.length;
    m.functions[row * ROW_WORDS + ROW.changed] = changed[row] ? 1 : 0;
    dropped.set([gone[row]!.length, ...gone[row]!], at("instrs") + row);
  });
  check(m, dropped);
}
const PAGE = 65536;
/** The core with all columns in its memory. */
function load(file: string, memory?: WebAssembly.Memory) {
  const from = performance.now();
  const module = new WebAssembly.Module(fs.readFileSync(file));
  const instance = new WebAssembly.Instance(module, memory ? { env: { memory } } : {});
  const start = performance.now() - from;
  const e = instance.exports as any;
  const mem: WebAssembly.Memory = memory ?? e.memory;
  const base = (e.__heap_base.value as number) + 1024;
  const need = base + bytesOf + 4 * droppedWords + 4 * 4 * (scratchWords(F) + 8) + 4 * PAGE * 4 + PAGE;
  if (need > mem.buffer.byteLength) mem.grow(Math.ceil((need - mem.buffer.byteLength) / PAGE));
  const { m, pointers, end } = place(mem.buffer, base + 128);
  new Int32Array(mem.buffer, base & ~15, 20).set([...pointers, kept.flags.length]);
  const dropped = new Int32Array(mem.buffer, end, droppedWords);
  const scratch = (end + 4 * droppedWords + 15) & ~15;
  return { e, mem, module, m, dropped, scratch, table: base & ~15, start, words: scratchWords(F) };
}

if (mode === "today") {
  const parts = { flags: { at: kept.flags, length: kept.flags.length } };
  for (let r = 0; r < rounds; r++) {
    const all = Array.from({ length: rows }, (_, row) => asToday(row, parts));
    const changed: boolean[] = [],
      gone: number[][] = Array.from({ length: rows }, () => []);
    const registries = gone.map((list) => ({ retire: (id: number) => list.push(id) }) as any);
    const from = performance.now();
    for (let row = 0; row < rows; row++) changed.push(dropDeadCode(all[row]!, registries[row]));
    times.push(performance.now() - from);
    if (r === rounds - 1) fromToday(all, changed, gone);
  }
  report("TypeScript today", times);
} else if (mode === "flat") {
  const { m } = place(new SharedArrayBuffer(bytesOf + 64), 0);
  const dropped = new Int32Array(new SharedArrayBuffer(4 * droppedWords));
  const pass = new FlatDeadCode(m, dropped);
  for (let r = 0; r < rounds; r++) {
    reset(m);
    const from = performance.now();
    for (let row = 0; row < rows; row++) pass.run(row);
    times.push(performance.now() - from);
  }
  check(m, dropped);
  report("TypeScript, new layout", times);
} else if (mode === "wasm" || mode === "each") {
  const c = load(argument);
  for (let r = 0; r < rounds; r++) {
    reset(c.m);
    const from = performance.now();
    let status = 0;
    if (mode === "wasm") status = c.e.js2_dead_code(c.table, 0, rows, c.scratch, c.words, c.dropped.byteOffset);
    else
      for (let row = 0; row < rows; row++)
        status |= c.e.js2_dead_code(c.table, row, 1, c.scratch, c.words, c.dropped.byteOffset);
    times.push(performance.now() - from);
    if (status) throw new Error(`status ${status}`);
  }
  check(c.m, c.dropped);
  report(
    `Wasm, ${mode === "wasm" ? "one call" : `${rows} calls`} (${argument.split("/").pop()}, start ${c.start.toFixed(2)} ms)`,
    times,
  );
} else if (mode === "copy") {
  // What a call costs while each function has its own arrays: columns in, the changed ones out, one call per function.
  const c = load(argument);
  const parts = { flags: { at: kept.flags, length: kept.flags.length } };
  const inside = new Int32Array(c.mem.buffer);
  const row = new Int32Array(c.mem.buffer, c.m.functions.byteOffset, ROW_WORDS);
  const words: (keyof Columns)[] = ["part", "result", "uses", "useCount", "buffers", "bufferCount", "next"];
  const alloc = Array.from({ length: rows }, (_, r) => kept.alloc.subarray(F[r * 12]!, F[r * 12]! + F[r * 12 + 1]!));
  for (let r = 0; r < rounds; r++) {
    const all = Array.from({ length: rows }, (_, row) => asToday(row, parts));
    const from = performance.now();
    for (let f = 0; f < rows; f++) {
      const p = all[f]!,
        n = p.part.length;
      for (const name of words) c.m[name].set((p[name as "part"].at as Int32Array).subarray(0, n));
      c.m.alloc.set(alloc[f]!);
      c.m.operands.set(p.operands.at.subarray(0, p.operands.length));
      c.m.firsts.set(p.firsts.at.subarray(0, p.firsts.length));
      let t = 0;
      p.blocks.forEach((b, i) => {
        c.m.blockFirst[i] = b.first;
        c.m.blockUses[i] = b.uses;
        c.m.blockUseCount[i] = b.useCount;
        c.m.blockSource[i] = i;
        c.m.blockTargets[i] = t;
        c.m.blockTargetCount[i] = b.targets.length;
        for (const target of b.targets) c.m.targets[t++] = target;
      });
      row.set([0, n, 0, p.operands.length, 0, p.firsts.length, 0, p.blocks.length, 0, t, p.valueRange, 0]);
      if (c.e.js2_dead_code(c.table, 0, 1, c.scratch, c.words, c.dropped.byteOffset)) throw new Error("status");
      p.part.at.set(c.m.part.subarray(0, n));
      p.next.at.set(c.m.next.subarray(0, n));
      p.firsts.at.set(c.m.firsts.subarray(0, p.firsts.length));
      p.blocks.forEach((b, i) => (b.first = c.m.blockFirst[i]!));
    }
    times.push(performance.now() - from);
  }
  void inside;
  report("Wasm, copied in and out for each function", times);
} else if (mode === "threads") {
  const [file, count] = argument.split(",") as [string, string];
  const threads = +count;
  const memory = new WebAssembly.Memory({ initial: 2048, maximum: 16384, shared: true });
  const c = load(file, memory);
  const STACK = 256 * 1024;
  const stacks = (c.scratch + threads * (4 * c.words + 16) + 15) & ~15;
  if (stacks + threads * STACK > memory.buffer.byteLength) throw new Error("memory");
  const control = new Int32Array(new SharedArrayBuffer(16)); // round, next function, threads that are done
  const data = {
    module: c.module,
    memory,
    control,
    rows,
    table: c.table,
    words: c.words,
    dropped: c.dropped.byteOffset,
  };
  const workers = Array.from(
    { length: threads - 1 },
    (_, i) =>
      new Worker(new URL("./worker.mjs", import.meta.url), {
        workerData: {
          ...data,
          scratch: c.scratch + (i + 1) * ((4 * c.words + 15) & ~15),
          stack: stacks + (i + 2) * STACK,
        },
      }),
  );
  await Promise.all(workers.map((w) => new Promise((ready) => w.once("message", ready))));
  for (let r = 0; r < rounds; r++) {
    reset(c.m);
    control[1] = control[2] = 0;
    const from = performance.now();
    Atomics.add(control, 0, 1);
    Atomics.notify(control, 0);
    for (let row; (row = Atomics.add(control, 1, 8)) < rows; )
      c.e.js2_dead_code(c.table, row, Math.min(8, rows - row), c.scratch, c.words, c.dropped.byteOffset);
    for (let done; (done = Atomics.load(control, 2)) < threads - 1; ) Atomics.wait(control, 2, done);
    times.push(performance.now() - from);
  }
  check(c.m, c.dropped);
  report(`Wasm, ${threads} threads`, times);
  for (const w of workers) void w.terminate();
} else if (mode === "scan") {
  const flags = kept.part.map((p) => (p < 0 ? 0 : kept.flags[p]!));
  let run: () => number;
  if (argument) {
    const c = load(argument);
    c.m.part.set(flags);
    run = () => c.e.js2_count_flagged(c.m.part.byteOffset, flags.length, 1);
  } else
    run = () => {
      let n = 0;
      for (let i = 0; i < flags.length; i++) if (flags[i]! & 1) n++;
      return n;
    };
  let n = 0;
  for (let r = 0; r < rounds; r++) {
    const from = performance.now();
    n = run();
    times.push(performance.now() - from);
  }
  if (n !== flags.reduce((sum, word) => sum + (word & 1), 0)) throw new Error("count");
  report(`scan ${argument ? argument.split("/").pop() : "TypeScript"}`, times);
}
