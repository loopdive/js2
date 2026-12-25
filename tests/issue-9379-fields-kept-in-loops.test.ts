// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9379) A field that a loop does not change is read once, in front of it.
import { describe, expect, it } from "vitest";
import type { Instr, ValType } from "../src/wasm/model/instructions.js";
import { walkInstructions } from "../src/wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import type { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import { compile } from "../src/index.js";
import {
  BACKENDS,
  constant,
  EMPTY,
  I32,
  INPUT,
  lower,
  nullable,
  reserveRecord,
  run,
} from "./helpers/neutral-programs.js";

interface Program {
  readonly box: number;
  /** A subtype of `box`. */
  readonly child: number;
  readonly other: number;
  /** `[box] -> []`: `bump` adds one to the box's field, `bumpAll` calls it, `bumpValue` calls it as a value, `look` only reads. */
  readonly functions: Readonly<Record<"bump" | "bumpAll" | "bumpValue" | "look", number>>;
  readonly signature: number;
}
type Fn = ReturnType<PhysicalModuleReservations["reserveFunction"]>;
const [BOX, CHILD, OTHER, SUM, SECOND, NONE] = [1, 2, 3, 4, 5, 6];
const get = (index: number): NeutralInstr => ({ op: "local.get", index });
const set = (index: number): NeutralInstr => ({ op: "local.set", index });
const add: NeutralInstr = { op: "i32.add" };
const loop = (...body: NeutralInstr[]): NeutralInstr => ({ op: "loop", blockType: EMPTY, body });
const read = (type: number, local: number): NeutralInstr[] => [get(local), { op: "record.get", type, field: 0 }];
const bump = (type: number, local: number): NeutralInstr[] => [
  get(local),
  ...read(type, local),
  constant(1),
  add,
  { op: "record.set", type, field: 0 },
];
const count = (type: number, local: number): NeutralInstr[] => [get(SUM), ...read(type, local), add, set(SUM)];
const callValue = (local: number, target: number, type: number): NeutralInstr[] => [
  get(local),
  { op: "function.value", function: target },
  { op: "function.call", type },
];
/** One pass for each unit of the input, at least one. */
const repeat = (...pass: NeutralInstr[]): NeutralInstr =>
  loop(...pass, INPUT, constant(1), { op: "i32.sub" }, { op: "local.tee", index: 0 }, { op: "br_if", depth: 0 });

/** `f: [i32] -> [i32]` answers `SUM`. `BOX` starts with 10, `CHILD` with 20, `OTHER` with 30; `NONE` is a null box. */
function build(body: (program: Program) => NeutralInstr[]): (tx: PhysicalModuleReservations) => void {
  return (tx) => {
    const box = reserveRecord(tx, "box", [I32]);
    const child = reserveRecord(tx, "child", [I32, { kind: "i64" }], box);
    const other = reserveRecord(tx, "other", [I32, { kind: "f64" }]);
    const signature = { params: [nullable(box)], results: [] };
    const signatureType = tx.internFunctionType(signature.params, signature.results);
    const reserve = (name: string) => tx.reserveFunction(name, name, signature);
    const [bumps, bumpsAll, bumpsValue, looks] = ["bump", "bumpAll", "bumpValue", "look"].map(reserve) as [
      Fn,
      Fn,
      Fn,
      Fn,
    ];
    const f = tx.reserveFunction("f", "f", { params: [I32], results: [I32] });
    tx.freezeReservations();
    tx.declareFunctionReference(bumps);
    tx.defineExport("export:f", "f", f);
    tx.fillFunction(bumps, { locals: [], body: bump(box, 0) });
    tx.fillFunction(bumpsAll, { locals: [], body: [get(0), { op: "call", funcIdx: bumps.handle }] });
    tx.fillFunction(bumpsValue, { locals: [], body: callValue(0, bumps.handle, signatureType) });
    tx.fillFunction(looks, { locals: [], body: [...read(box, 0), { op: "drop" }] });
    const locals: ValType[] = [nullable(box), nullable(child), nullable(other), I32, nullable(box), nullable(box)];
    const program: Program = {
      box,
      child,
      other,
      functions: { bump: bumps.handle, bumpAll: bumpsAll.handle, bumpValue: bumpsValue.handle, look: looks.handle },
      signature: signatureType,
    };
    tx.fillFunction(f, {
      locals: locals.map((type, index) => ({ name: `l${index}`, type })),
      body: [
        ...[constant(10), { op: "record.new", type: box } as const, set(BOX)],
        ...[
          constant(20),
          { op: "i64.const", value: 0n } as const,
          { op: "record.new", type: child } as const,
          set(CHILD),
        ],
        ...[
          constant(30),
          { op: "f64.const", value: 0 } as const,
          { op: "record.new", type: other } as const,
          set(OTHER),
        ],
        ...body(program),
        get(SUM),
      ],
    });
  };
}
const callOn = (local: number, funcIdx: number): NeutralInstr[] => [get(local), { op: "call", funcIdx }];

/** Each program changes what it reads, so a field kept over the loop would give another sum. */
const CHANGES: Record<string, { body: (p: Program) => NeutralInstr[]; sum: number }> = {
  "a write in the loop": { body: (p) => [repeat(...count(p.box, BOX), ...bump(p.box, BOX))], sum: 33 },
  "a write behind a second name": {
    body: (p) => [get(BOX), set(SECOND), repeat(...count(p.box, BOX), ...bump(p.box, SECOND))],
    sum: 33,
  },
  "a write as a subtype": {
    body: (p) => [get(CHILD), set(SECOND), repeat(...count(p.box, SECOND), ...bump(p.child, CHILD))],
    sum: 63,
  },
  "a write as a supertype": {
    body: (p) => [get(CHILD), set(SECOND), repeat(...count(p.child, CHILD), ...bump(p.box, SECOND))],
    sum: 63,
  },
  "a write in a called function": {
    body: (p) => [repeat(...count(p.box, BOX), ...callOn(BOX, p.functions.bump))],
    sum: 33,
  },
  "a write further down the calls": {
    body: (p) => [repeat(...count(p.box, BOX), ...callOn(BOX, p.functions.bumpAll))],
    sum: 33,
  },
  "a write in a function value": {
    body: (p) => [repeat(...count(p.box, BOX), ...callValue(BOX, p.functions.bump, p.signature))],
    sum: 33,
  },
  "a write in a function value that a called function calls": {
    body: (p) => [repeat(...count(p.box, BOX), ...callOn(BOX, p.functions.bumpValue))],
    sum: 33,
  },
  "a write in an inner loop": {
    body: (p) => [repeat(...count(p.box, BOX), loop(...bump(p.box, BOX), constant(0), { op: "br_if", depth: 0 }))],
    sum: 33,
  },
  "a new record in the variable": {
    body: (p) => [
      repeat(...count(p.box, BOX), ...read(p.box, BOX), constant(1), add, { op: "record.new", type: p.box }, set(BOX)),
    ],
    sum: 33,
  },
  "a write between two loops": {
    body: (p) => [
      loop(...count(p.box, BOX), constant(0), { op: "br_if", depth: 0 }),
      ...bump(p.box, BOX),
      loop(...count(p.box, BOX), constant(0), { op: "br_if", depth: 0 }),
    ],
    sum: 21,
  },
};
/** `loads`: what stays in the loop, because it changes there. */
const KEPT: Record<string, { body: (p: Program) => NeutralInstr[]; sum: number; loads?: number }> = {
  "nothing is written": { body: (p) => [repeat(...count(p.box, BOX))], sum: 30 },
  "a field of another type is written": {
    body: (p) => [repeat(...count(p.box, BOX), ...bump(p.other, OTHER))],
    sum: 30,
    loads: 1,
  },
  "a function that only reads is called": {
    body: (p) => [repeat(...count(p.box, BOX), ...callOn(BOX, p.functions.look))],
    sum: 30,
  },
  "an inner loop reads it": {
    body: (p) => [repeat(loop(...count(p.box, BOX), constant(0), { op: "br_if", depth: 0 }))],
    sum: 30,
  },
};

async function compiled(source: string): Promise<(n: number) => number> {
  const { binary, success } = await compile(source, { target: "linear", ir: true, fileName: "a.ts" } as never);
  expect(success).toBe(true);
  const { instance } = await WebAssembly.instantiate(binary as BufferSource, {});
  return instance.exports.run as (n: number) => number;
}
/** The loads inside the loops of `f`. */
function loadsInLoops(body: (p: Program) => NeutralInstr[]): number {
  const { functions } = lower("linear", build(body)) as { functions: { name: string; body: Instr[] }[] };
  let loads = 0;
  walkInstructions(functions.find(({ name }) => name === "f")!.body, (instr) => {
    if (instr.op === "loop") walkInstructions(instr.body, (inner) => void (loads += inner.op === "i32.load" ? 1 : 0));
  });
  return loads;
}

describe.each(BACKENDS)("fields in loops on %s (#9379)", (backend) => {
  it.each(Object.entries({ ...CHANGES, ...KEPT }))("%s", (_, { body, sum }) => {
    expect(run(backend, build(body)).f!(3)).toBe(sum);
  });
  it("traps for a null reference only where the loop reads it", () => {
    const readsNull = (p: Program): NeutralInstr => ({
      op: "if",
      blockType: EMPTY,
      then: count(p.box, NONE),
    });
    const f = (limit: number) =>
      run(
        backend,
        build((p) => [
          repeat(INPUT, constant(limit), { op: "i32.gt_s" }, readsNull(p), get(SUM), constant(1), add, set(SUM)),
        ]),
      ).f!;
    expect(f(3)(3)).toBe(3);
    expect(() => f(2)(3)).toThrow(WebAssembly.RuntimeError);
  });
});

it.each(BACKENDS)("a field behind the first page is not read for null on %s (#9379)", (backend) => {
  const fields: ValType[] = Array.from({ length: 9000 }, () => ({ kind: "f64" }));
  const program = (tx: PhysicalModuleReservations): void => {
    const large = reserveRecord(tx, "large", fields);
    const f = tx.reserveFunction("f", "f", { params: [I32], results: [I32] });
    tx.freezeReservations();
    tx.defineExport("export:f", "f", f);
    const last: NeutralInstr[] = [get(1), { op: "record.get", type: large, field: 8999 }, { op: "drop" }];
    tx.fillFunction(f, {
      locals: [{ name: "none", type: nullable(large) }],
      body: [loop(INPUT, { op: "if", blockType: EMPTY, then: last }), constant(7)],
    });
  };
  expect(run(backend, program).f!(0)).toBe(7);
});

describe("reads in front of a loop (#9379)", () => {
  it.each(Object.entries(KEPT))("leave only what changes in the loop when %s", (_, { body, loads = 0 }) => {
    expect(loadsInLoops(body)).toBe(loads);
  });
  it("leave a read in the loop that changes the field", () => {
    expect(loadsInLoops(CHANGES["a write in the loop"]!.body)).toBeGreaterThan(0);
  });
  it("cover the elements of a typed array", async () => {
    const source = `
      const a = new Float64Array(64), b = new Float64Array(64);
      export function run(n: number): number {
        const x = a, y = b;
        for (let i = 0; i < 64; i++) y[i] = i;
        for (let r = 0; r < n; r++) for (let i = 0; i < 64; i++) x[i] = x[i] * 0.5 + y[i];
        return x[63];
      }`;
    expect((await compiled(source))(3)).toBe(63 * 1.75);
  });
  it("see what a captured function changes", async () => {
    const source = `
      function via(depth: number, f: () => void): void { if (depth > 0) { via(depth - 1, f); return; } f(); }
      export function run(passes: number): number {
        let n = 10;
        const f = () => { n = n + 1; };
        let sum = 0;
        for (let i = 0; i < passes; i++) { sum += n; via(i, f); }
        return sum;
      }`;
    expect((await compiled(source))(4)).toBe(46);
  });
});
