// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9617) What holds for all that a place of the program ever holds is not tested where the place is read. Each kind of
// place gets a record in one program, and in another also null and a record of a different type, which must still trap.
import { describe, expect, it } from "vitest";
import { lowerToLinearMemory } from "../src/backend/linear/module-lowering.js";
import { emitBinary } from "../src/emit/binary.js";
import { createEmptyModule } from "../src/ir/types.js";
import type { ValType } from "../src/wasm/model/instructions.js";
import { walkInstructions } from "../src/wasm/model/instruction-walk.js";
import type { NeutralInstr as Op } from "../src/wasm/model/neutral-instructions.js";
import type { StartModule } from "../src/wasm/physical/started-module.js";
import {
  constant,
  emitGc,
  I32,
  INPUT,
  instantiate,
  neutralModule,
  nullable,
  outcome,
} from "./helpers/neutral-programs.js";

const ANY: ValType = { kind: "eqref" };
const F64: ValType = { kind: "f64" };
const [LEFT, RIGHT, HOLDER, WIDER, ITEMS, OTHERS, CACHE, ENTRY, PASS, PASS_TWO, THROWN, RUN] = Array.from(
  { length: 12 },
  (_, type) => type,
) as [number, number, number, number, number, number, number, number, number, number, number, number];
/** Functions that give back what they get. `F` and `G` are the program's exports. */
const [SAME, TAIL, TAIL_OF_VALUE, SECOND, F, G] = [0, 1, 2, 3, 4, 5];
const [ANYTHING, OBJECT, RECORDS, NUMBERED] = [1, 2, 3, 4];
const [KEPT, HANDLER] = [0, 1];

const get = (index: number): Op => ({ op: "local.get", index });
const set = (index: number): Op => ({ op: "local.set", index });
const call = (funcIdx: number): Op => ({ op: "call", funcIdx });
const make = (type: number): Op => ({ op: "record.new", type });
const NOTHING: Op = { op: "object.null", type: LEFT };
const left = (value = 7): Op[] => [constant(value), make(LEFT)];
const RIGHT_ONE: Op[] = [{ op: "f64.const", value: 1 }, make(RIGHT)];
/** `[any] -> [i32]`: traps unless it is a left record. */
const READ: Op[] = [
  { op: "object.as", type: LEFT },
  { op: "record.get", type: LEFT, field: 0 },
];
const choose = (type: ValType, then: Op[], otherwise: Op[]): Op => ({
  op: "if",
  blockType: { kind: "val", type },
  then,
  else: otherwise,
});
/** A left record for 0, null for 1, a right record for any other input. */
const ANY_OF_THREE: Op[] = [
  INPUT,
  { op: "i32.eqz" },
  choose(ANY, left(), [INPUT, constant(1), { op: "i32.eq" }, choose(ANY, [NOTHING], RIGHT_ONE)]),
];
const link = (op: "record.get" | "record.set", type: number): Op => ({ op, type, field: 1 });
const at = (op: "sequence.get" | "sequence.set", type = ITEMS): Op => ({ op, type, inBounds: true });
const block = (...body: Op[]): Op => ({ op: "block", blockType: { kind: "val", type: ANY }, body });

function program(exported: Readonly<Record<string, Op[]>>) {
  const mod = neutralModule();
  const record = (name: string, types: ValType[], superTypeIdx = -1) => ({
    kind: "struct" as const,
    name,
    superTypeIdx,
    fields: types.map((type, index) => ({ name: `f${index}`, type, mutable: true })),
  });
  const array = (name: string, element: ValType) => ({ kind: "array" as const, name, element, mutable: true });
  const signature = (params: ValType[], results: ValType[]) => ({ kind: "func" as const, params, results });
  mod.types.push(
    record("left", [I32]),
    record("right", [F64]),
    record("holder", [I32, ANY]),
    record("wider", [I32, ANY, F64], HOLDER),
    array("items", { kind: "anyref" }),
    array("others", ANY),
    { ...record("cache", [I32, ANY]), role: "cache" },
    signature([I32], [I32]),
    signature([ANY], [ANY]),
    signature([ANY], [ANY, I32]),
    signature([ANY], []),
    signature([], []),
  );
  mod.tags.push({ name: "thrown", typeIdx: THROWN });
  mod.globals.push({ name: "kept", type: ANY, mutable: true, init: left(1) });
  const handler: Op[] = [{ op: "function.value", function: SAME }];
  mod.globals.push({ name: "handler", type: nullable(PASS), mutable: true, init: handler });
  const define = (name: string, typeIdx: number, body: Op[], locals: ValType[] = []): number =>
    mod.functions.push({
      name,
      typeIdx,
      exported: false,
      locals: locals.map((type, index) => ({ name: `l${index}`, type })),
      body,
    }) - 1;
  define("same", PASS, [INPUT]);
  define("tail", PASS, [INPUT, { op: "return_call", funcIdx: SAME }]);
  define("tailOfValue", PASS, [
    INPUT,
    { op: "function.value", function: SAME },
    { op: "function.tail_call", type: PASS },
  ]);
  mod.declaredFuncRefs.push(SAME);
  define("second", PASS_TWO, [INPUT, constant(3)]);
  for (const [name, body] of Object.entries(exported)) {
    const index = define(name, ENTRY, body, [ANY, nullable(HOLDER), nullable(ITEMS), nullable(OTHERS)]);
    mod.exports.push({ name, desc: { kind: "func", index } });
  }
  return mod;
}
type Program = ReturnType<typeof program>;

const inLinearMemory = (mod: Program, start?: StartModule) => lowerToLinearMemory(mod, { analyzes: true, start });
const onBoth = (exported: Readonly<Record<string, Op[]>>) => [
  instantiate(emitGc(program(exported))),
  instantiate(emitBinary(inLinearMemory(program(exported)))),
];
/** How many traps the function `name` has. */
function traps({ functions }: ReturnType<typeof inLinearMemory>, name: string): number {
  let count = 0;
  walkInstructions(
    functions.find((fn) => fn.name === name)!.body,
    ({ op }) => void (count += Number(op === "unreachable")),
  );
  return count;
}

const newHolder = (type = HOLDER): Op[] => [
  constant(0),
  NOTHING,
  ...(type === WIDER ? [{ op: "f64.const", value: 0 } as const] : []),
  make(type),
];

/** Takes the value that `value` leaves through a place. Nothing else ever is in the place. */
const PLACES: Readonly<Record<string, (value: Op[]) => Op[]>> = {
  "a field its record is made with": (value) => [constant(0), ...value, make(HOLDER), link("record.get", HOLDER)],
  "a field of a subtype": (value) => [
    constant(0),
    ...value,
    { op: "f64.const", value: 0 },
    make(WIDER),
    set(OBJECT),
    get(OBJECT),
    link("record.get", HOLDER),
  ],
  "an element of a new sequence": (value) => [
    ...value,
    constant(3),
    { op: "sequence.new", type: ITEMS },
    constant(2),
    at("sequence.get"),
  ],
  "a listed element": (value) => [
    ...left(),
    ...value,
    { op: "sequence.new_fixed", type: ITEMS, length: 2 },
    constant(1),
    at("sequence.get"),
  ],
  "a written element": (value) => [
    ...left(),
    constant(2),
    { op: "sequence.new", type: ITEMS },
    set(RECORDS),
    get(RECORDS),
    constant(1),
    ...value,
    at("sequence.set"),
    get(RECORDS),
    constant(1),
    at("sequence.get"),
  ],
  "an element that a fill wrote": (value) => [
    ...left(),
    constant(2),
    { op: "sequence.new", type: ITEMS },
    set(RECORDS),
    get(RECORDS),
    constant(0),
    ...value,
    constant(2),
    { op: "sequence.fill", type: ITEMS },
    get(RECORDS),
    constant(1),
    at("sequence.get"),
  ],
  "a copied element": (value) => [
    ...left(),
    constant(1),
    { op: "sequence.new", type: ITEMS },
    set(RECORDS),
    ...value,
    constant(1),
    { op: "sequence.new", type: OTHERS },
    set(NUMBERED),
    get(RECORDS),
    constant(0),
    get(NUMBERED),
    constant(0),
    constant(1),
    { op: "sequence.copy", to: ITEMS, from: OTHERS },
    get(RECORDS),
    constant(0),
    at("sequence.get"),
  ],
  "a global": (value) => [...value, { op: "global.set", index: KEPT }, { op: "global.get", index: KEPT }],
  "a parameter and a result": (value) => [...value, call(SAME)],
  "a result of several": (value) => [...value, call(SECOND), { op: "drop" }],
  "the result of a tail call": (value) => [...value, call(TAIL)],
  "a function value": (value) => [
    ...value,
    { op: "function.value", function: SAME },
    { op: "function.call", type: PASS },
  ],
  "a function value that the program starts with": (value) => [
    ...value,
    { op: "global.get", index: HANDLER },
    { op: "function.call", type: PASS },
  ],
  "the tail call of a function value": (value) => [...value, call(TAIL_OF_VALUE)],
  "a block": (value) => [block(...value)],
  "a branch": (value) => [block(...value, { op: "br", depth: 0 })],
  "a branch on a condition": (value) => [
    block(...value, constant(1), { op: "br_if", depth: 0 }, { op: "drop" }, ...left()),
  ],
  "an arm": (value) => [constant(1), choose(ANY, value, left())],
  "a variable": (value) => [...value, set(ANYTHING), get(ANYTHING)],
};

describe("#9617 every kind of place", () => {
  it.each(Object.entries(PLACES))("%s", (_name, through) => {
    const known = inLinearMemory(program({ f: [...through(left()), ...READ] }));
    expect(traps(known, "f")).toBe(0);
    expect(instantiate(emitBinary(known)).f!(0)).toBe(7);

    const [gc, linear] = onBoth({ f: [...through(ANY_OF_THREE), ...READ] }).map(({ f }) =>
      [0, 1, 2, 0].map((input) => outcome(() => f!(input))),
    );
    expect(gc).toEqual([7, "trap", "trap", 7]);
    expect(linear).toEqual(gc);
  });

  it("an element that was never written", () => {
    const body: Op[] = [
      constant(1),
      { op: "sequence.new_default", type: ITEMS },
      set(RECORDS),
      INPUT,
      { op: "if", blockType: { kind: "empty" }, then: [get(RECORDS), constant(0), ...left(), at("sequence.set")] },
      get(RECORDS),
      constant(0),
      at("sequence.get"),
      ...READ,
    ];
    for (const { f } of onBoth({ f: body }))
      expect([1, 0].map((input) => outcome(() => f!(input)))).toEqual([7, "trap"]);
  });

  it("a value that was caught", () => {
    const body: Op[] = [
      block(
        {
          op: "try_table",
          blockType: { kind: "empty" },
          body: [
            INPUT,
            constant(3),
            { op: "i32.ne" },
            { op: "if", blockType: { kind: "empty" }, then: [...ANY_OF_THREE, { op: "throw", tagIdx: 0 }] },
          ],
          catches: [{ kind: "catch", tagIdx: 0, depth: 0 }],
        },
        ...left(),
      ),
      ...READ,
    ];
    for (const { f } of onBoth({ f: body }))
      expect([0, 1, 2, 3].map((input) => outcome(() => f!(input)))).toEqual([7, "trap", "trap", 7]);
  });
});

describe("#9617 what reaches a place from elsewhere", () => {
  const RESULT: Op[] = [constant(0)];
  const readKept: Op[] = [{ op: "global.get", index: KEPT }, ...READ];

  it("weakens a reader that was looked at before", () => {
    for (const { read, write } of onBoth({
      read: readKept,
      write: [...ANY_OF_THREE, { op: "global.set", index: KEPT }, ...RESULT],
    })) {
      const seen = [outcome(() => read!(0))];
      for (const input of [0, 1, 0, 2]) {
        write!(input);
        seen.push(outcome(() => read!(0)));
      }
      expect(seen).toEqual([1, 7, "trap", 7, "trap"]);
    }
  });

  it("and only if that code can run", () => {
    const mod = program({ read: readKept });
    mod.functions[SECOND]!.body.unshift(NOTHING, { op: "global.set", index: KEPT });
    const lowered = inLinearMemory(mod);
    expect(traps(lowered, "read")).toBe(0);
    expect(lowered.functions[SECOND]!.body).toEqual([{ op: "unreachable" }]);
  });

  it("the host passes anything", () => {
    const mod = program({ f: [...left(), call(SAME), ...READ] });
    mod.exports.push({ name: "same", desc: { kind: "func", index: SAME } });
    expect(traps(inLinearMemory(mod), "f")).toBeGreaterThan(0);
  });

  it("the host writes an exported global", () => {
    const mod = program({ read: readKept });
    mod.exports.push({ name: "kept", desc: { kind: "global", index: KEPT } });
    expect(traps(inLinearMemory(mod), "read")).toBeGreaterThan(0);
  });

  it("the globals that the program starts with", () => {
    const mod = program({ read: readKept, write: [...left(), { op: "global.set", index: KEPT }, ...RESULT] });
    mod.globals[KEPT]!.init = [NOTHING];
    const { read, write } = instantiate(emitBinary(inLinearMemory(mod)));
    expect(outcome(() => read!(0))).toBe("trap");
    write!(0);
    expect(read!(0)).toBe(7);
  });

  it("the objects that the program starts with", () => {
    const readLink: Op[] = [
      { op: "global.get", index: KEPT },
      { op: "object.as", type: HOLDER },
    ];
    const f = [...readLink, link("record.get", HOLDER), ...READ];
    const startingWith = (init: Op[], type = HOLDER) => {
      const mod = program({ f: f.map((op) => ("type" in op && op.type === HOLDER ? { ...op, type } : op)) as Op[] });
      mod.globals[KEPT]!.init = [constant(0), ...init, make(type)];
      return inLinearMemory(mod);
    };
    expect(traps(startingWith(left()), "f")).toBe(0);
    for (const init of [[NOTHING], RIGHT_ONE]) {
      const { f } = instantiate(emitBinary(startingWith(init)));
      expect(outcome(() => f!(0))).toBe("trap");
    }
    // The runtime may have emptied it.
    expect(traps(startingWith(left(), CACHE), "f")).toBeGreaterThan(0);
  });
});

describe("#9617 a program whose start ran while compiling", () => {
  const start: StartModule = (module) => {
    const binary = emitBinary({ ...createEmptyModule(), ...module });
    try {
      return { exports: instantiate(binary) as unknown as WebAssembly.Exports, size: binary.length };
    } catch {
      return undefined;
    }
  };
  /** The global begins with null. The start gives it a holder whose link `value` makes. */
  const started = (value: Op[], run = start) => {
    const holder: Op[] = [
      { op: "global.get", index: KEPT },
      { op: "object.as", type: HOLDER },
    ];
    const mod = program({ f: [...holder, link("record.get", HOLDER), ...READ] });
    mod.globals[KEPT]!.init = [NOTHING];
    const body: Op[] = [
      ...newHolder(),
      { op: "global.set", index: KEPT },
      ...holder,
      ...value,
      link("record.set", HOLDER),
    ];
    mod.startFuncIdx = mod.functions.push({ name: "start", typeIdx: RUN, exported: false, locals: [], body }) - 1;
    return inLinearMemory(mod, run);
  };

  it("begins with what the start left", () => {
    const lowered = started(left());
    expect(lowered.startFuncIdx).toBeUndefined();
    expect(traps(lowered, "f")).toBe(0);
    expect(instantiate(emitBinary(lowered)).f!(0)).toBe(7);
  });
  it.each<[string, Op[]]>([
    ["null", [NOTHING]],
    ["a record of another type", RIGHT_ONE],
  ])("%s that the start left still traps", (_name, value) => {
    const { f } = instantiate(emitBinary(started(value)));
    expect(outcome(() => f!(0))).toBe("trap");
  });
  it("a start that must stay counts as code of the program", () => {
    const lowered = started(left(), () => undefined);
    expect(lowered.startFuncIdx).toBeDefined();
    expect(instantiate(emitBinary(lowered)).f!(0)).toBe(7);
  });
});
