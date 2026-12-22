// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { lowerToLinearMemory } from "../src/backend/linear/module-lowering.js";
import { createEmptyModule } from "../src/ir/types.js";
import { walkInstructions } from "../src/wasm/model/instruction-walk.js";
import type { ValType } from "../src/wasm/model/instructions.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import { BACKENDS, constant, EMPTY, I32, INPUT, outcome, run } from "./helpers/neutral-programs.js";

interface Program {
  readonly left: number;
  readonly right: number;
  /** `[i32] -> []`, throws unless the operand is zero. */
  readonly throwIf: number;
}
const [X, Y, HELD] = [1, 2, 3];
const get = (index: number): NeutralInstr => ({ op: "local.get", index });
const set = (index: number): NeutralInstr => ({ op: "local.set", index });
const block = (...body: NeutralInstr[]): NeutralInstr => ({ op: "block", blockType: EMPTY, body });
const loop = (...body: NeutralInstr[]): NeutralInstr => ({ op: "loop", blockType: EMPTY, body });
const when = (then: NeutralInstr[], otherwise?: NeutralInstr[]): NeutralInstr => ({
  op: "if",
  blockType: EMPTY,
  then,
  ...(otherwise && { else: otherwise }),
});

/**
 * Two unrelated record types and one exported function `f: [i32] -> [i32]` with two locals for any object and `HELD` for
 * a left record that is never null.
 */
function build(body: (program: Program) => NeutralInstr[]): (tx: PhysicalModuleReservations) => void {
  return (tx) => {
    const record = (name: string): number =>
      tx.reserveType(name, {
        kind: "struct",
        name,
        superTypeIdx: -1,
        fields: [{ name: name, type: name === "left" ? I32 : { kind: "f64" }, mutable: true }],
      }).typeIndex;
    const [left, right] = [record("left"), record("right")];
    tx.reserveTag("thrown", { params: [], results: [] }, { kind: "internal", name: "thrown" });
    const throwIf = tx.reserveFunction("throwIf", "throwIf", { params: [I32], results: [] });
    const f = tx.reserveFunction("f", "f", { params: [I32], results: [I32] });
    tx.freezeReservations();
    tx.defineExport("export:f", "f", f);
    tx.fillFunction(throwIf, { locals: [], body: [INPUT, when([{ op: "throw", tagIdx: 0 }])] });
    const any: ValType = { kind: "anyref" };
    tx.fillFunction(f, {
      locals: [
        ...["x", "y"].map((name) => ({ name, type: any })),
        { name: "held", type: { kind: "ref", typeIdx: left } },
      ],
      body: body({ left, right, throwIf: throwIf.handle }),
    });
  };
}
const newLeft = ({ left }: Program): NeutralInstr[] => [INPUT, { op: "record.new", type: left }];
const newRight = ({ right }: Program): NeutralInstr[] => [
  { op: "f64.const", value: 1 },
  { op: "record.new", type: right },
];
const isLeft = ({ left }: Program, index = X): NeutralInstr[] => [get(index), { op: "object.is", type: left }];
/** A right record for zero, otherwise a left one, by way of `X`. */
const either = (p: Program): NeutralInstr[] => [INPUT, when([...newLeft(p), set(X)], [...newRight(p), set(X)]), get(X)];
const readLeft = ({ left }: Program, index = X): NeutralInstr[] => [
  get(index),
  { op: "object.as", type: left },
  { op: "record.get", type: left, field: 0 },
];

const readHeld = ({ left }: Program): NeutralInstr[] => [get(HELD), { op: "record.get", type: left, field: 0 }];

/** Each program would answer something else, or not trap, if a fact outlived the point it holds at. */
const FACTS_END: Record<string, (program: Program) => NeutralInstr[]> = {
  "at an assignment": (p) => [...either(p), set(Y), ...newLeft(p), set(X), get(Y), set(X), ...isLeft(p)],
  "for a value read before the assignment": (p) => [
    ...either(p),
    set(X),
    get(X),
    ...newRight(p),
    set(X),
    { op: "object.is", type: p.left },
    when([...isLeft(p), { op: "return" }]),
    constant(9),
  ],
  "where two arms meet": (p) => [...either(p), { op: "drop" }, ...isLeft(p)],
  "where null comes in": (p) => [INPUT, when([...newLeft(p), set(X)]), get(X), { op: "object.is_null" }],
  "where a branch arrives": (p) => [
    ...newRight(p),
    set(X),
    block(INPUT, { op: "br_if", depth: 0 }, ...newLeft(p), set(X)),
    ...isLeft(p),
  ],
  "where a branch table arrives": (p) => [
    ...newRight(p),
    set(X),
    block(
      block(INPUT, { op: "i32.eqz" }, { op: "br_if", depth: 0 }, INPUT, {
        op: "br_table",
        targets: [1],
        defaultDepth: 1,
      }),
      ...newLeft(p),
      set(X),
    ),
    ...isLeft(p),
  ],
  "where a loop repeats": (p) => [
    ...newLeft(p),
    set(X),
    loop(...isLeft(p), { op: "i32.eqz" }, when([constant(7), { op: "return" }]), ...newRight(p), set(X), INPUT, {
      op: "br_if",
      depth: 0,
    }),
    constant(3),
  ],
  "where a loop repeats with null": (p) => [
    ...newLeft(p),
    set(X),
    loop(
      get(X),
      { op: "object.is_null" },
      when([constant(7), { op: "return" }]),
      { op: "object.null" },
      set(X),
      INPUT,
      constant(1),
      { op: "i32.sub" },
      { op: "local.tee", index: 0 },
      constant(0),
      { op: "i32.gt_s" },
      { op: "br_if", depth: 0 },
    ),
    constant(3),
  ],
  "where an exception arrives": (p) => [
    ...newLeft(p),
    set(X),
    block({
      op: "try_table",
      blockType: EMPTY,
      body: [...newRight(p), set(X), INPUT, { op: "call", funcIdx: p.throwIf }, ...newLeft(p), set(X)],
      catches: [{ kind: "catch_all", depth: 0 }],
    }),
    ...isLeft(p),
  ],
  "after a condition with or": (p) => [
    INPUT,
    when([...newLeft(p), set(X)], [...newLeft(p), set(Y)]),
    ...isLeft(p),
    ...isLeft(p, Y),
    { op: "i32.or" },
    when([...isLeft(p), { op: "return" }]),
    constant(9),
  ],
  "after a condition with and that fails": (p) => [
    INPUT,
    when([...newLeft(p), set(X)]),
    ...isLeft(p),
    INPUT,
    constant(1),
    { op: "i32.sub" },
    { op: "i32.and" },
    when([constant(5), { op: "return" }]),
    ...readLeft(p),
  ],
};

describe("#8445 a proven fact ends where it stops being true", () => {
  it.each(Object.entries(FACTS_END))("%s", (_name, body) => {
    const [gc, linear] = BACKENDS.map((backend) => {
      const { f } = run(backend, build(body));
      return [0, 1, 2].map((input) => outcome(() => f!(input)));
    });
    expect(linear).toEqual(gc);
  });
});

/** The conditions `f` tests and the traps behind them, once lowered. */
function emitted(body: (program: Program) => NeutralInstr[]): { readonly tests: number; readonly traps: number } {
  const module = createEmptyModule();
  const tx = new PhysicalModuleReservations(module, "neutral");
  build(body)(tx);
  tx.seal();
  const f = lowerToLinearMemory(module).functions.find(({ name }) => name === "f")!;
  const ops: string[] = [];
  walkInstructions(f.body, ({ op }) => ops.push(op));
  const count = (op: string): number => ops.filter((each) => each === op).length;
  return { tests: count("i64.shr_u"), traps: count("unreachable") };
}

describe("#8445 a proven fact is not tested again", () => {
  it.each<[string, (program: Program) => NeutralInstr[], { tests: number; traps: number }]>([
    [
      "a cast behind its test",
      (p) => [
        ...newLeft(p),
        { op: "local.tee", index: Y },
        set(X),
        ...readLeft(p),
        ...readLeft(p, Y),
        { op: "i32.add" },
      ],
      { tests: 0, traps: 0 },
    ],
    [
      "a cast in the arm of its test",
      (p) => [...isLeft(p), when([...readLeft(p), { op: "return" }]), constant(0)],
      { tests: 1, traps: 0 },
    ],
    [
      "a cast behind a guard that leaves",
      (p) => [
        block(...isLeft(p), { op: "i32.eqz" }, { op: "br_if", depth: 0 }, ...readLeft(p), { op: "return" }),
        constant(0),
      ],
      { tests: 1, traps: 0 },
    ],
    ["the second of two casts", (p) => [...readLeft(p), ...readLeft(p), { op: "i32.add" }], { tests: 1, traps: 1 }],
    [
      "a cast in a loop that does not assign the variable",
      (p) => [...readLeft(p), { op: "drop" }, loop(...readLeft(p), { op: "br_if", depth: 0 }), constant(0)],
      { tests: 1, traps: 1 },
    ],
    [
      "a variable without null that a loop assigns",
      (p) => [
        ...newLeft(p),
        set(HELD),
        loop(...readHeld(p), { op: "drop" }, ...newLeft(p), set(HELD), INPUT, { op: "br_if", depth: 0 }),
        ...readHeld(p),
      ],
      { tests: 0, traps: 0 },
    ],
  ])("%s", (_name, body, expected) => {
    expect(emitted(body)).toEqual(expected);
  });
});

// WasmGC traps where such a variable is read; the backend finds it when it compiles.
describe("#8445 a variable without null is set before it is read", () => {
  it.each<[string, (program: Program) => NeutralInstr[]]>([
    ["never set", readHeld],
    ["set in one arm", (p) => [INPUT, when([...newLeft(p), set(HELD)]), ...readHeld(p)]],
    [
      "set behind what may throw",
      (p) => [
        block({
          op: "try_table",
          blockType: EMPTY,
          body: [INPUT, { op: "call", funcIdx: p.throwIf }, ...newLeft(p), set(HELD)],
          catches: [{ kind: "catch_all", depth: 0 }],
        }),
        ...readHeld(p),
      ],
    ],
  ])("%s", (_name, body) => {
    expect(() => emitted(body)).toThrow("read before it is set");
  });
});
