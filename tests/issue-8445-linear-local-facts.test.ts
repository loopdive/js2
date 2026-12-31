// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { lowerToLinearMemory } from "../src/backend/linear/module-lowering.js";
import { createEmptyModule } from "../src/ir/types.js";
import { walkInstructions } from "../src/wasm/model/instruction-walk.js";
import type { ValType } from "../src/wasm/model/instructions.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import { neutralProgram } from "../src/wasm/physical/neutral-program.js";
import {
  BACKENDS,
  constant,
  EMPTY,
  I32,
  INPUT,
  nullable,
  outcome,
  reserveRecord,
  run,
} from "./helpers/neutral-programs.js";

interface Program {
  readonly left: number;
  readonly right: number;
  /** A subtype of `left`. */
  readonly child: number;
  /** A sequence of left records. */
  readonly links: number;
  /** `[i32] -> []`, throws unless the operand is zero. */
  readonly throwIf: number;
}
const [X, Y, HELD, LINK, LINKS, NUMBER, COUNT, SUM] = [1, 2, 3, 4, 5, 6, 7, 8];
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
 * One exported function `f: [i32] -> [i32]`. `X` and `Y` hold any object, `HELD` and `LINK` a left record, `LINKS` a
 * sequence of those and `NUMBER` a number. Each may be null, as output declares every reference.
 */
function build(body: (program: Program) => NeutralInstr[]): (tx: PhysicalModuleReservations) => void {
  return (tx) => {
    const sequence = (name: string, element: ValType): number =>
      tx.reserveType(name, { kind: "array", name, element, mutable: true }).typeIndex;
    const left = reserveRecord(tx, "left", [I32]);
    const right = reserveRecord(tx, "right", [{ kind: "f64" }]);
    const child = reserveRecord(tx, "child", [I32, { kind: "i64" }], left);
    const number = tx.reserveType("number", {
      kind: "struct",
      name: "number",
      superTypeIdx: -1,
      fields: [{ name: "value", type: { kind: "f64" }, mutable: true }],
      role: "number",
    }).typeIndex;
    const links = sequence("links", nullable(left));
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
        { name: "held", type: nullable(left) },
        { name: "link", type: nullable(left) },
        { name: "links", type: nullable(links) },
        { name: "number", type: nullable(number) },
        ...["count", "sum"].map((name) => ({ name, type: I32 })),
      ],
      body: body({ left, right, child, links, throwIf: throwIf.handle }),
    });
  };
}
const newLeft = ({ left }: Program): NeutralInstr[] => [INPUT, { op: "record.new", type: left }];
const newRight = ({ right }: Program): NeutralInstr[] => [
  { op: "f64.const", value: 1 },
  { op: "record.new", type: right },
];
const newChild = ({ child }: Program): NeutralInstr[] => [
  INPUT,
  { op: "i64.const", value: 0n },
  { op: "record.new", type: child },
];
const isLeft = ({ left }: Program, index = X): NeutralInstr[] => [get(index), { op: "object.is", type: left }];
/** A right record for zero, otherwise a left one, by way of `X`. */
const either = (p: Program): NeutralInstr[] => [INPUT, when([...newLeft(p), set(X)], [...newRight(p), set(X)]), get(X)];
const readLeft = ({ left }: Program, index = X): NeutralInstr[] => [
  get(index),
  { op: "object.as", type: left },
  { op: "record.get", type: left, field: 0 },
];

const readField = ({ left }: Program, index: number): NeutralInstr[] => [
  get(index),
  { op: "record.get", type: left, field: 0 },
];
const readHeld = (p: Program): NeutralInstr[] => readField(p, HELD);
const leave = (value: number): NeutralInstr[] => [constant(value), { op: "return" }];
const isNull = (index: number): NeutralInstr[] => [get(index), { op: "object.is_null" }];
/** Count the input down; true while it is positive. */
const countDown: NeutralInstr[] = [
  INPUT,
  constant(1),
  { op: "i32.sub" },
  { op: "local.tee", index: 0 },
  constant(0),
  { op: "i32.gt_s" },
];
/** Leaves the block around it with `X` a right record; at its end `X` is a left one. */
const leftUnless = (p: Program, ...jump: NeutralInstr[]): NeutralInstr[] => [
  ...newRight(p),
  set(X),
  block(...jump, ...newLeft(p), set(X)),
  ...isLeft(p),
];
/** A left record in `X` that a loop replaces by `change`; 7 if the loop then does not find a left one. */
const changedInLoop = (p: Program, ...change: NeutralInstr[]): NeutralInstr[] => [
  ...newLeft(p),
  set(X),
  loop(...isLeft(p), { op: "i32.eqz" }, when(leave(7)), ...change, ...countDown, { op: "br_if", depth: 0 }),
  constant(3),
];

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
  "where a conditional branch arrives": (p) => leftUnless(p, INPUT, { op: "br_if", depth: 0 }),
  "where a branch arrives": (p) => leftUnless(p, INPUT, when([{ op: "br", depth: 1 }])),
  "where the target of a branch table arrives": (p) =>
    leftUnless(p, block(INPUT, { op: "br_table", targets: [1], defaultDepth: 0 })),
  "where the default of a branch table arrives": (p) =>
    leftUnless(p, block(INPUT, { op: "br_table", targets: [0], defaultDepth: 1 })),
  "where a loop repeats": (p) => changedInLoop(p, ...newRight(p), set(X)),
  "where a loop repeats behind a tee": (p) =>
    changedInLoop(p, ...newRight(p), { op: "local.tee", index: X }, { op: "drop" }),
  "where a loop repeats behind an arm": (p) => changedInLoop(p, INPUT, when([...newRight(p), set(X)])),
  "where a loop repeats with null": (p) => [
    ...newLeft(p),
    set(X),
    loop(...isNull(X), when(leave(7)), { op: "object.null" }, set(X), ...countDown, { op: "br_if", depth: 0 }),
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
    when(leave(5)),
    ...readLeft(p),
  ],
  "after a test for null with and that fails": () => [
    ...isNull(X),
    constant(0),
    { op: "i32.and" },
    when(leave(5)),
    ...isNull(X),
  ],
  "after a condition with xor": (p) => [
    ...newRight(p),
    set(X),
    ...isLeft(p),
    constant(1),
    { op: "i32.xor" },
    when([...isLeft(p), { op: "return" }]),
    constant(9),
  ],
  "after a test that fails": (p) => [...newRight(p), set(X), ...isLeft(p), when(leave(5)), ...isLeft(p)],
  "in the arm behind a test that fails": (p) => [
    ...newRight(p),
    set(X),
    ...isLeft(p),
    when(leave(5), [...isLeft(p), { op: "return" }]),
    constant(8),
  ],
  "in the arm of a test for null": () => [...isNull(X), when([...isNull(X), { op: "return" }]), constant(4)],
  "behind an arm without another": (p) => [...newLeft(p), set(X), INPUT, when([...newRight(p), set(X)]), ...isLeft(p)],
  "behind an arm that leaves": () => [INPUT, when(leave(5)), ...isNull(X)],
  "behind a conditional branch": (p) => [
    ...newRight(p),
    set(X),
    block(...isLeft(p), { op: "br_if", depth: 0 }, ...isLeft(p), { op: "return" }),
    constant(4),
  ],
};
/** A declared type says less than it seems to. */
const DECLARED: Record<string, (program: Program) => NeutralInstr[]> = {
  "a cast of null to its own type traps": ({ left }) => [
    { op: "object.null", type: left },
    { op: "object.as", type: left },
    { op: "drop" },
    constant(1),
  ],
  "null is not of its own type": ({ left }) => [
    { op: "object.null", type: left },
    { op: "object.is", type: left },
  ],
  "a cast that allows null does not exclude it": ({ left }) => [
    get(X),
    { op: "object.as", type: left, nullable: true },
    { op: "object.is_null" },
  ],
  "writing through null traps": ({ left }) => [
    get(LINK),
    constant(1),
    { op: "record.set", type: left, field: 0 },
    constant(1),
  ],
  "the null of a type is null among all objects": () => [get(LINK), set(X), ...isNull(X)],
  "a record is not of a subtype": (p) => [...newLeft(p), { op: "object.is", type: p.child }],
  "a variable is null until it is set": () => isNull(HELD),
  "and so is one of whole values": () => isNull(NUMBER),
  "reading through it traps": readHeld,
  "it is set where the same condition holds": (p) => [
    INPUT,
    when([...newLeft(p), set(HELD)]),
    INPUT,
    when([...readHeld(p), { op: "return" }]),
    constant(9),
  ],
  "it is set by the round before": (p) => [
    loop(
      get(COUNT),
      when([...readHeld(p), get(SUM), { op: "i32.add" }, set(SUM)]),
      get(COUNT),
      constant(5),
      { op: "i32.add" },
      { op: "record.new", type: p.left },
      set(HELD),
      get(COUNT),
      constant(1),
      { op: "i32.add" },
      { op: "local.tee", index: COUNT },
      constant(3),
      { op: "i32.lt_s" },
      { op: "br_if", depth: 0 },
    ),
    get(SUM),
  ],
  "it is set behind what may throw": (p) => [
    block({
      op: "try_table",
      blockType: EMPTY,
      body: [INPUT, { op: "call", funcIdx: p.throwIf }, ...newLeft(p), set(HELD)],
      catches: [{ kind: "catch_all", depth: 0 }],
    }),
    ...readHeld(p),
  ],
  "anything goes where control does not get": () => [
    INPUT,
    when(leave(1), leave(2)),
    get(HELD),
    set(HELD),
    constant(3),
  ],
};

function expectAgreement(body: (program: Program) => NeutralInstr[]): void {
  const [gc, linear] = BACKENDS.map((backend) => {
    const { f } = run(backend, build(body));
    return [0, 1, 2, 3].map((input) => outcome(() => f!(input)));
  });
  expect(linear).toEqual(gc);
}

describe("#8445 a proven fact ends where it stops being true", () => {
  it.each(Object.entries(FACTS_END))("%s", (_name, body) => expectAgreement(body));
});
describe("#8445 a declared type is not taken for more than it says", () => {
  it.each(Object.entries(DECLARED))("%s", (_name, body) => expectAgreement(body));
});

/** The program in linear memory. */
function lowered(program: (tx: PhysicalModuleReservations) => void) {
  const module = createEmptyModule();
  const tx = new PhysicalModuleReservations(module, "neutral");
  program(tx);
  tx.seal();
  return lowerToLinearMemory(neutralProgram(module));
}

/** `X` and `Y` hold null, a left or a right record. */
const anything = (p: Program): NeutralInstr[] => [
  INPUT,
  when([INPUT, constant(1), { op: "i32.eq" }, when([...newLeft(p), set(X)], [...newRight(p), set(X)])]),
  get(X),
  set(Y),
];

/** The conditions `f` tests and the traps behind them, once lowered. */
function emitted(body: (program: Program) => NeutralInstr[]): { readonly tests: number; readonly traps: number } {
  const f = lowered(build((p) => [...anything(p), ...body(p)])).functions.find(({ name }) => name === "f")!;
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
      (p) => [
        ...readLeft(p),
        { op: "drop" },
        loop(...readLeft(p), { op: "drop" }, ...countDown, { op: "br_if", depth: 0 }),
        constant(0),
      ],
      { tests: 1, traps: 1 },
    ],
    [
      "null in a variable, but in the loop that assigns it",
      (p) => [
        ...newLeft(p),
        set(HELD),
        loop(...readHeld(p), { op: "drop" }, ...newLeft(p), set(HELD), ...countDown, { op: "br_if", depth: 0 }),
        ...readHeld(p),
      ],
      { tests: 0, traps: 1 },
    ],
    [
      "two casts behind a condition with and",
      (p) => [
        ...isLeft(p),
        ...isLeft(p, Y),
        { op: "i32.and" },
        when([...readLeft(p), ...readLeft(p, Y), { op: "i32.add" }, { op: "return" }]),
        constant(0),
      ],
      { tests: 2, traps: 0 },
    ],
    [
      "two casts behind a guard with or",
      (p) => [
        ...isLeft(p),
        { op: "i32.eqz" },
        ...isLeft(p, Y),
        { op: "i32.eqz" },
        { op: "i32.or" },
        when(leave(0)),
        ...readLeft(p),
        ...readLeft(p, Y),
        { op: "i32.add" },
      ],
      { tests: 2, traps: 0 },
    ],
    [
      "a cast in the other arm",
      (p) => [...isLeft(p), { op: "i32.eqz" }, when(leave(0), [...readLeft(p), { op: "return" }]), constant(0)],
      { tests: 1, traps: 0 },
    ],
    [
      "a cast behind arms of which one leaves",
      (p) => [...isLeft(p), when([], leave(0)), ...readLeft(p)],
      { tests: 1, traps: 0 },
    ],
    [
      "a cast where the branch of its test arrives",
      (p) => [block(...isLeft(p), { op: "br_if", depth: 0 }, ...leave(0)), ...readLeft(p)],
      { tests: 1, traps: 0 },
    ],
    [
      "a cast in a guarded body that assigns the variable later",
      (p) => [
        ...readLeft(p),
        block({
          op: "try_table",
          blockType: EMPTY,
          body: [...readLeft(p), { op: "drop" }, { op: "object.null" }, set(X)],
          catches: [{ kind: "catch_all", depth: 0 }],
        }),
      ],
      { tests: 1, traps: 1 },
    ],
    [
      "a cast to any object",
      (p) => [...newLeft(p), set(X), get(X), { op: "object.as", type: COMPARABLE_OBJECT }, { op: "object.is_null" }],
      { tests: 0, traps: 0 },
    ],
    [
      "a cast to the supertype and back",
      (p) => [
        ...newChild(p),
        set(X),
        get(X),
        { op: "object.as", type: p.left },
        set(Y),
        get(Y),
        { op: "object.as", type: p.child },
        { op: "record.get", type: p.child, field: 0 },
      ],
      { tests: 0, traps: 0 },
    ],
    [
      "the type behind a cast that allows null, once a test for the supertype excludes null",
      (p) => [
        get(X),
        { op: "object.as", type: p.child, nullable: true },
        { op: "drop" },
        ...isLeft(p),
        when([
          get(X),
          { op: "object.as", type: p.child },
          { op: "record.get", type: p.child, field: 0 },
          { op: "return" },
        ]),
        constant(0),
      ],
      { tests: 1, traps: 1 },
    ],
    [
      "null in the variable that was cast",
      (p) => [
        get(X),
        { op: "object.as", type: p.left, nullable: true },
        { op: "object.is_null" },
        when(leave(0)),
        ...readLeft(p),
      ],
      { tests: 1, traps: 1 },
    ],
    [
      "the type of what is cast as a value and as an object",
      (p) => [
        get(X),
        { op: "value.from_object" },
        { op: "value.to_object" },
        { op: "object.as", type: p.left },
        { op: "drop" },
        get(X),
        { op: "value.from_object" },
        { op: "value.to_object" },
        { op: "object.as", type: p.left },
        { op: "record.get", type: p.left, field: 0 },
      ],
      { tests: 1, traps: 1 },
    ],
    [
      "the type of what is certainly not null",
      (p) => [
        get(X),
        { op: "object.non_null" },
        { op: "object.as", type: p.left },
        { op: "drop" },
        get(X),
        { op: "object.non_null" },
        { op: "object.as", type: p.left },
        { op: "record.get", type: p.left, field: 0 },
      ],
      { tests: 1, traps: 2 },
    ],
    [
      "null behind a read",
      (p) => [...readField(p, LINK), ...readField(p, LINK), { op: "i32.add" }],
      { tests: 0, traps: 1 },
    ],
    [
      "null behind a write",
      (p) => [get(LINK), constant(1), { op: "record.set", type: p.left, field: 0 }, ...readField(p, LINK)],
      { tests: 0, traps: 1 },
    ],
    ["null behind a guard", (p) => [...isNull(LINK), when(leave(0)), ...readField(p, LINK)], { tests: 0, traps: 0 }],
    ...(
      [
        ["read of an element", ({ links }) => [INPUT, { op: "sequence.get", type: links }, { op: "drop" }], 1],
        ["write of an element", ({ links }) => [INPUT, get(LINK), { op: "sequence.set", type: links }], 1],
        ["fill", ({ links }) => [INPUT, get(LINK), INPUT, { op: "sequence.fill", type: links }], 0],
        ["copy", ({ links }) => [INPUT, get(LINKS), INPUT, INPUT, { op: "sequence.copy", to: links, from: links }], 0],
      ] as [string, (program: Program) => NeutralInstr[], number][]
    ).map(([access, rest, traps]): [string, (program: Program) => NeutralInstr[], { tests: number; traps: number }] => [
      `null in a sequence behind a ${access}`,
      (p) => [get(LINKS), ...rest(p), get(LINKS), { op: "sequence.length" }],
      { tests: 0, traps },
    ]),
  ])("%s", (_name, body, expected) => {
    expect(emitted(body)).toEqual(expected);
    expectAgreement(body);
  });
});

// Behind output, only a program pass declares a type without null, and linear memory relies on it. So a program that may
// bring null there is refused, as WasmGC refuses it.
describe("#8445 null does not get where the declared type has none", () => {
  interface Types {
    /** A record without null, and a sequence of them. */
    readonly held: { readonly kind: "ref"; readonly typeIdx: number };
    readonly sequence: { readonly kind: "ref"; readonly typeIdx: number };
  }
  type Place = (types: Types) => { global?: [ValType, NeutralInstr[]]; local?: ValType; body?: NeutralInstr[] };
  it.each<[string, Place, string]>([
    [
      "from a variable read before it gets a value",
      ({ held, sequence }) => ({
        local: held,
        body: [
          { op: "local.get", index: 0 },
          constant(1),
          { op: "sequence.new", type: sequence.typeIdx },
          { op: "drop" },
        ],
      }),
      "may be null is used as",
    ],
    [
      "in a new sequence",
      ({ sequence: { typeIdx } }) => ({
        body: [constant(1), { op: "sequence.new_default", type: typeIdx }, { op: "drop" }],
      }),
      "are never null",
    ],
    [
      "in a global",
      ({ held }) => ({ global: [held, [{ op: "object.null", type: held.typeIdx }]] }),
      "may be null is used as",
    ],
    [
      "in a sequence a global starts with",
      ({ sequence }) => ({
        global: [sequence, [constant(1), { op: "sequence.new_default", type: sequence.typeIdx }]],
      }),
      "are never null",
    ],
  ])("%s", (_name, place, message) => {
    const program = (tx: PhysicalModuleReservations): void => {
      const fields = [{ name: "value", type: I32, mutable: true }];
      const record = tx.reserveType("record", { kind: "struct", name: "record", superTypeIdx: -1, fields });
      const held = { kind: "ref", typeIdx: record.typeIndex } as const;
      const sequence = tx.reserveType("sequence", { kind: "array", name: "sequence", element: held, mutable: true });
      const { global, local, body = [] } = place({ held, sequence: { kind: "ref", typeIdx: sequence.typeIndex } });
      const target = global && tx.reserveGlobal("held", "held", global[0], true);
      const f = tx.reserveFunction("f", "f", { params: [], results: [] });
      tx.freezeReservations();
      if (target) tx.fillGlobal(target, global[1]);
      tx.fillFunction(f, { locals: local ? [{ name: "held", type: local }] : [], body });
    };
    expect(() => lowered(program)).toThrow(message);
  });
});
