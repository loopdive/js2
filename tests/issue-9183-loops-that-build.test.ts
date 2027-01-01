// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9183) A loop whose passes build something that stays soon stops looking at its memory, and starts again as soon as
// its passes leave something to give back.
import { describe, expect, it } from "vitest";
import { emitBinary } from "../src/emit/binary.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import type { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import {
  constant,
  EMPTY,
  type Exports,
  I32,
  INPUT,
  instantiate,
  lower,
  nullable,
  reserveRecord,
} from "./helpers/neutral-programs.js";

const BATCH = 2 ** 14;
const MIB = 2 ** 20;
/** What a pass leaves behind: more than a loop allocates before it looks at its memory. */
const SPENT_NUMBERS = 7500;

const at = (index: number): NeutralInstr => ({ op: "local.get", index });
const to = (index: number): NeutralInstr => ({ op: "local.set", index });

const forms = ["then", "else", "early exit"] as const;
type Form = (typeof forms)[number];
function retain(form: Form, counter: number, kept: number, build: NeutralInstr[]): NeutralInstr[] {
  const operands = [at(counter), at(kept)];
  if (form === "then") return [...operands, { op: "i32.lt_u" }, { op: "if", blockType: EMPTY, then: build }];
  const skip: NeutralInstr[] = [...operands, { op: "i32.ge_u" }];
  if (form === "else") return [...skip, { op: "if", blockType: EMPTY, then: [], else: build }];
  return [{ op: "block", blockType: EMPTY, body: [...skip, { op: "br_if", depth: 0 }, ...build] }];
}

/**
 * `run(passes, kept)`: the first `kept` passes add a box to a chain and write it into an older object. The answer is the
 * length of the chain.
 * `often(runs, passes)`: 100 building passes, then `runs` runs of `passes` that build nothing, from a loop that keeps a box.
 */
function programs(tx: PhysicalModuleReservations, form: Form): void {
  const [kept, counter, last, holder] = [1, 2, 3, 4];
  const box = reserveRecord(tx, "box", [I32, { kind: "anyref" }]);
  const type = { kind: "array", name: "numbers", element: I32, mutable: true } as const;
  const numbers = tx.reserveType("numbers", type).typeIndex;
  const run = tx.reserveFunction("run", "run", { params: [I32, I32], results: [I32] });
  const often = tx.reserveFunction("often", "often", { params: [I32, I32], results: [I32] });
  tx.freezeReservations();
  const lengthOf = (older: number): NeutralInstr[] => [at(older), { op: "record.get", type: box, field: 0 }];
  /** One more box in front of the chain in the local `older`. */
  const grow = (older: number): NeutralInstr[] => [
    ...lengthOf(older),
    constant(1),
    { op: "i32.add" },
    at(older),
    { op: "record.new", type: box },
    to(older),
  ];
  const start = (older: number): NeutralInstr[] => [
    constant(0),
    { op: "object.null" },
    { op: "record.new", type: box },
    to(older),
  ];
  const repeat = (index: number, times: NeutralInstr, pass: NeutralInstr[]): NeutralInstr => {
    const body: NeutralInstr[] = [
      at(index),
      times,
      { op: "i32.ge_u" },
      { op: "br_if", depth: 1 },
      ...pass,
      at(index),
      constant(1),
      { op: "i32.add" },
      to(index),
      { op: "br", depth: 0 },
    ];
    return { op: "block", blockType: EMPTY, body: [{ op: "loop", ofProgram: true, blockType: EMPTY, body }] };
  };
  const build: NeutralInstr[] = [...grow(last), at(holder), at(last), { op: "record.set", type: box, field: 1 }];
  tx.fillFunction(run, {
    locals: [
      { name: "counter", type: I32 },
      { name: "last", type: nullable(box) },
      { name: "holder", type: nullable(box) },
    ],
    body: [
      ...start(last),
      ...start(holder),
      repeat(counter, INPUT, [
        constant(-1),
        constant(SPENT_NUMBERS),
        { op: "sequence.new", type: numbers },
        { op: "drop" },
        ...retain(form, counter, kept, build),
      ]),
      ...lengthOf(last),
    ],
  });
  const callRun = (passes: NeutralInstr, keptPasses: number): NeutralInstr[] => [
    passes,
    constant(keptPasses),
    { op: "call", funcIdx: run.handle },
    { op: "drop" },
  ];
  tx.fillFunction(often, {
    locals: [
      { name: "counter", type: I32 },
      { name: "chain", type: nullable(box) },
    ],
    body: [
      ...start(3),
      ...callRun(constant(100), 100),
      repeat(2, INPUT, [...callRun(at(1), 0), ...grow(3)]),
      ...lengthOf(3),
    ],
  });
  tx.defineExport("export run", "run", run);
  tx.defineExport("export often", "often", often);
}

interface Program {
  readonly run: (passes: number, kept: number) => number | bigint;
  readonly often: (runs: number, passes: number) => number | bigint;
  readonly memory: WebAssembly.Memory;
  readonly patience: WebAssembly.Global;
  readonly due: WebAssembly.Global;
  /** How many writes took the long way. */
  readonly notes: WebAssembly.Global;
  /** (#9466) Behind this address a loop has the heap collected. */
  readonly collected: WebAssembly.Global;
}
/** The module, with the variables of the loop in `run` and a count of the slow writes to look at. `atLoops` sets `collected` when a loop begins. */
function instance(atLoops?: number, form: Form = "then"): Program {
  const lowered = lower("linear", (tx) => programs(tx, form));
  const indexOf = (name: string): number => lowered.globals.findIndex((global) => global.name === name);
  const notes = lowered.globals.length;
  lowered.globals.push({ name: "notes", type: I32, mutable: true, init: [{ op: "i32.const", value: 0 }] });
  lowered.functions
    .find(({ name }) => name === "__region_note_write")!
    .body.unshift(
      { op: "global.get", index: notes },
      { op: "i32.const", value: 1 },
      { op: "i32.add" },
      { op: "global.set", index: notes },
    );
  const collected = indexOf("__heap_loopLimit");
  if (atLoops !== undefined)
    lowered.functions
      .find(({ name }) => name === "__region_first_limit")!
      .body.unshift({ op: "i32.const", value: atLoops }, { op: "global.set", index: collected });
  const shown = { patience: indexOf("__region_patience"), due: indexOf("__region_due"), notes, collected };
  for (const [name, index] of Object.entries(shown)) lowered.exports.push({ name, desc: { kind: "global", index } });
  lowered.exports.push({ name: "memory", desc: { kind: "memory", index: 0 } });
  return instantiate(emitBinary(lowered)) as Exports & Program;
}

describe("#9183 a loop that builds something", () => {
  it("waits longer each time its memory had to stay, and its writes are short again meanwhile", () => {
    const { run, patience, notes } = instance();
    expect(run(64, 64)).toBe(64);
    // Its 2 MB were looked at six times, not sixty.
    expect(patience.value).toBeGreaterThanOrEqual(BATCH * 2 ** 4);
    expect(patience.value).toBeLessThanOrEqual(2 * MIB);
    expect(notes.value).toBeGreaterThan(0);
    expect(notes.value).toBeLessThan(16);
  });

  it("remembers from one run of the loop to the next, and still gives back", () => {
    const { run, memory, patience } = instance();
    for (let call = 0; call < 20; call++) expect(run(64, 64)).toBe(64);
    expect(patience.value).toBeGreaterThanOrEqual(BATCH * 2 ** 4);
    expect(run(1500, 0)).toBe(0);
    expect(patience.value).toBe(BATCH);
    expect(memory.buffer.byteLength).toBeLessThan(20 * MIB);
  });

  // With ten passes, each region that began after a long wait began in the last one, and so never showed anything.
  it.each([40, 10])("gives back what many runs of %i passes leave, each shorter than the wait", (passes) => {
    const { often, memory } = instance();
    const runs = 20_000 / passes;
    expect(often(runs, passes)).toBe(runs);
    // They leave 600 MB.
    expect(memory.buffer.byteLength).toBeLessThan(150 * MIB);
  });

  it("does not wait for an address from a time when the heap was larger", () => {
    const { run, patience, due } = instance();
    due.value = 1024 * MIB;
    patience.value = 2 * MIB;
    expect(run(1500, 0)).toBe(0);
    expect(patience.value).toBe(BATCH);
  });

  it("does not wait with a collection until there is no room for the copies any more (#9466)", () => {
    const [low, highest, high] = [512 * MIB, 1024 * MIB, 1600 * MIB];
    for (const [limit, expected] of [
      [low, low],
      [high, highest],
    ] as const) {
      const betweenCalls = instance();
      betweenCalls.collected.value = limit;
      expect([betweenCalls.run(0, 0), betweenCalls.collected.value]).toEqual([0, expected]);
      const inCall = instance(limit);
      expect([inCall.run(1500, 0), inCall.collected.value]).toEqual([0, expected]);
    }
  });

  describe.each(forms)("region boundary with %s", (form) => {
    it.each([0, 1, 3])("checks a region at the collection limit with %i retained boxes", (kept) => {
      const limit = 3 * BATCH;
      const { run, collected } = instance(limit, form);
      expect(run(3, kept)).toBe(kept);
      // The first box precedes the region. Only boxes allocated later can pin it.
      if (kept === 3) expect(collected.value).toBeGreaterThan(limit);
      else expect(collected.value).toBe(limit);
    });
  });

  it("uses only the collection delay after a region had to stay at the limit", () => {
    const { run, patience, due } = instance(3 * BATCH);
    const first = instance(3 * BATCH);
    first.patience.value = 4 * BATCH;
    expect(first.run(1, 1)).toBe(1);
    patience.value = 4 * BATCH;
    expect(run(2, 2)).toBe(2);
    expect(patience.value).toBe(2 * BATCH);
    expect(due.value).toBe(first.due.value);
  });

  it("tries nothing in a run that allocates less than a batch", () => {
    const { run, due } = instance();
    expect(run(0, 0)).toBe(0);
    expect(due.value).toBe(0);
  });

  it("waits for 256 MB at most", () => {
    const { run, patience, due } = instance(512 * MIB); // Nothing is collected before the region had to stay.
    patience.value = 256 * MIB;
    due.value = 0;
    expect(run(64, 64)).toBe(64);
    expect(patience.value).toBe(256 * MIB);
    expect(due.value).toBeGreaterThan(256 * MIB);
  });
});
