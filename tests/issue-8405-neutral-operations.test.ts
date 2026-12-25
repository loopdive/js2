// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8405) The neutral operations the IR lowering needs beyond records, sequences and strings, on both backends.
import { describe, expect, it } from "vitest";
import type { ValType } from "../src/wasm/model/instructions.js";
import { type NeutralInstr, SMALL_INTEGER } from "../src/wasm/model/neutral-instructions.js";
import { createAnyStringType } from "../src/runtime/wasmgc/values/string-layouts.js";
import type { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import {
  BACKENDS,
  type Backend,
  constant,
  EMPTY,
  type Exports,
  I32,
  INPUT,
  nullable,
  outcome,
  run,
} from "./helpers/neutral-programs.js";

const VALUE: ValType = { kind: "externref" };
const FUNCTION: ValType = { kind: "funcref" };
const OBJECT: ValType = { kind: "anyref" };
const INPUTS = [0, 1, 2, 3, -1];
const LOCALS = [OBJECT, FUNCTION];

interface Program {
  readonly box: number;
  readonly otherBox: number;
  readonly values: number;
  readonly closure: number;
  /** `[closure, i32] -> [i32]`, the type of `add` and `multiply`. */
  readonly method: number;
  /** `[i32] -> [i32]`, the type of `negate`. */
  readonly unary: number;
  readonly add: number;
  readonly negate: number;
  readonly thrown: number;
  readonly held: number;
}

function reserveProgram(tx: PhysicalModuleReservations) {
  const field = (name: string, type: ValType) => ({ name, type, mutable: true });
  const struct = (name: string, fields: ReturnType<typeof field>[]) =>
    tx.reserveType(name, { kind: "struct", name, fields }).typeIndex;
  const box = struct("box", [field("x", I32)]);
  const closure = struct("closure", [field("func", FUNCTION), field("bound", I32)]);
  const element: ValType = { kind: "externref" };
  const signature = { params: [nullable(closure), I32], results: [I32] };
  const add = tx.reserveFunction("add", "add", signature);
  const negate = tx.reserveFunction("negate", "negate", { params: [I32], results: [I32] });
  const held = tx.reserveGlobal("held", "held", { kind: "ref", typeIdx: closure }, true);
  const program: Program = {
    box,
    otherBox: struct("other", [field("x", I32)]),
    values: tx.reserveType("values", { kind: "array", name: "values", element, mutable: true }).typeIndex,
    closure,
    method: tx.internFunctionType(signature.params, signature.results),
    unary: tx.internFunctionType([I32], [I32]),
    add: add.handle,
    negate: negate.handle,
    thrown: 0,
    held: 0,
  };
  tx.reserveTag("thrown", { params: [VALUE], results: [] }, { kind: "defined", name: "thrown" });
  const fill = (): void => {
    for (const target of [add, negate]) tx.declareFunctionReference(target);
    const bound: NeutralInstr[] = [INPUT, { op: "record.get", type: closure, field: 1 }];
    const sum: NeutralInstr[] = [...bound, { op: "local.get", index: 1 }, { op: "i32.add" }];
    tx.fillFunction(add, { locals: [], body: sum });
    tx.fillFunction(negate, { locals: [], body: [constant(0), INPUT, { op: "i32.sub" }] });
    const held5: NeutralInstr[] = [{ op: "function.value", function: add.handle }, constant(5)];
    tx.fillGlobal(held, [...held5, { op: "record.new", type: closure }]);
  };
  return { program, fill };
}

/** One exported function `[i32] -> [i32]` per body, with a local for an object (1) and one for a function (2). */
function runBodies(backend: Backend, bodies: (program: Program) => Record<string, NeutralInstr[]>): Exports {
  return run(backend, (tx) => {
    const { program, fill } = reserveProgram(tx);
    const functions = Object.entries(bodies(program)).map(([name, body]) => ({
      name,
      body,
      reserved: tx.reserveFunction(`f:${name}`, name, { params: [I32], results: [I32] }),
    }));
    tx.freezeReservations();
    fill();
    for (const { name, body, reserved } of functions) {
      tx.defineExport(`export:${name}`, name, reserved);
      tx.fillFunction(reserved, { locals: LOCALS.map((type, index) => ({ name: `l${index}`, type })), body });
    }
  });
}

function expectOnBoth(bodies: (program: Program) => Record<string, NeutralInstr[]>, expected: object): void {
  for (const backend of BACKENDS) {
    const outcomes = Object.entries(runBodies(backend, bodies)).filter(([name]) => name !== "memory");
    expect(
      Object.fromEntries(outcomes.map(([name, f]) => [name, INPUTS.map((n) => outcome(() => f(n)))])),
      backend,
    ).toEqual(expected);
  }
}

const HELD_OBJECT = 1;
const HELD_FUNCTION = 2;
const local = (index: number, op: "local.get" | "local.tee" = "local.get"): NeutralInstr => ({ op, index });
const choose = (type: ValType, then: NeutralInstr[], otherwise: NeutralInstr[]): NeutralInstr[] => [
  INPUT,
  { op: "if", blockType: { kind: "val", type }, then, else: otherwise },
];

describe("#8405 neutral operations answer and trap alike", () => {
  it("on function values", () => {
    expectOnBoth(
      ({ closure, method, unary, add, negate, held }) => {
        const either = choose(
          FUNCTION,
          [{ op: "function.value", function: add }],
          [{ op: "function.value", function: negate }],
        );
        const get = (field: number): NeutralInstr => ({ op: "record.get", type: closure, field });
        return {
          calls: [
            INPUT,
            { op: "function.value", function: negate },
            { op: "object.as", type: unary },
            { op: "function.call", type: unary },
          ],
          callsClosure: [
            { op: "global.get", index: held },
            INPUT,
            { op: "global.get", index: held },
            get(0),
            { op: "object.as", type: method },
            { op: "function.call", type: method },
          ],
          callsNull: [
            INPUT,
            { op: "function.null" },
            { op: "object.as", type: unary, nullable: true },
            { op: "function.call", type: unary },
          ],
          isMethod: [...either, { op: "object.is", type: method }],
          isUnary: [...either, { op: "object.is", type: unary }],
          callsAnother: [INPUT, ...either, { op: "object.as", type: unary }, { op: "function.call", type: unary }],
          isNull: [...choose(FUNCTION, either, [{ op: "function.null" }]), { op: "object.is_null" }],
          castsNull: [
            ...choose(FUNCTION, either, [{ op: "function.null" }]),
            local(HELD_FUNCTION, "local.tee"),
            { op: "object.as", type: method },
            { op: "drop" },
            local(HELD_FUNCTION),
            { op: "object.is_null" },
          ],
        };
      },
      {
        calls: [0, -1, -2, -3, 1],
        callsClosure: [5, 6, 7, 8, 4],
        callsNull: Array(5).fill("trap"),
        isMethod: [0, 1, 1, 1, 1],
        isUnary: [1, 0, 0, 0, 0],
        callsAnother: [0, "trap", "trap", "trap", "trap"],
        isNull: [1, 0, 0, 0, 0],
        castsNull: ["trap", 0, 0, 0, 0],
      },
    );
  });

  it("on small integers", () => {
    expectOnBoth(
      ({ box }) => {
        const either = choose(
          OBJECT,
          [INPUT, constant(1 << 28), { op: "i32.mul" }, { op: "integer.box" }],
          [INPUT, { op: "record.new", type: box }],
        );
        return {
          isInteger: [...either, { op: "object.is", type: SMALL_INTEGER }],
          isBox: [...either, { op: "object.is", type: box }],
          unboxes: [...either, { op: "object.as", type: SMALL_INTEGER }, { op: "integer.unbox" }],
          asValue: [
            INPUT,
            { op: "integer.box" },
            { op: "value.from_object" },
            { op: "value.to_object" },
            { op: "object.as", type: SMALL_INTEGER },
            { op: "integer.unbox" },
          ],
        };
      },
      {
        isInteger: [0, 1, 1, 1, 1],
        isBox: [1, 0, 0, 0, 0],
        unboxes: ["trap", 2 ** 28, 2 ** 29, 3 * 2 ** 28, -(2 ** 28)],
        asValue: INPUTS,
      },
    );
  });

  it("on sequences of one value, null and equal types", () => {
    expectOnBoth(
      ({ box, otherBox, values }) => {
        const newBox: NeutralInstr[] = [INPUT, { op: "record.new", type: box }];
        const boxAt = (index: NeutralInstr): NeutralInstr[] => [
          index,
          { op: "sequence.get", type: values },
          { op: "value.to_object" },
          { op: "object.as", type: box },
          { op: "record.get", type: box, field: 0 },
        ];
        const threeValues = (value: NeutralInstr[]): NeutralInstr[] => [
          ...value,
          constant(3),
          { op: "sequence.new", type: values },
        ];
        const heldValues: NeutralInstr[] = [local(HELD_OBJECT), { op: "object.as", type: values }];
        const maybe = choose(OBJECT, newBox, [{ op: "object.null" }]);
        return {
          repeats: [...threeValues([...newBox, { op: "value.from_object" }]), ...boxAt(INPUT)],
          fills: [
            ...threeValues([{ op: "value.null" }]),
            local(HELD_OBJECT, "local.tee"),
            { op: "object.as", type: values },
            INPUT,
            constant(8),
            { op: "record.new", type: box },
            { op: "value.from_object" },
            constant(2),
            { op: "sequence.fill", type: values },
            ...heldValues,
            ...boxAt(constant(1)),
          ],
          fillsNull: [
            ...threeValues([...newBox, { op: "value.from_object" }]),
            local(HELD_OBJECT, "local.tee"),
            { op: "object.as", type: values },
            constant(0),
            { op: "value.null" },
            INPUT,
            { op: "sequence.fill", type: values },
            ...heldValues,
            constant(0),
            { op: "sequence.get", type: values },
            { op: "object.is_null" },
          ],
          nullable: [...maybe, { op: "object.as", type: box, nullable: true }, { op: "object.is_null" }],
          nullableOther: [...newBox, { op: "object.as", type: values, nullable: true }, { op: "object.is_null" }],
          nullValue: [{ op: "value.null" }, { op: "value.to_object" }, { op: "object.is_null" }],
          equalTypes: [...newBox, { op: "object.is", type: otherBox }],
        };
      },
      {
        repeats: [0, 1, 2, "trap", "trap"],
        fills: [8, 8, "trap", "trap", "trap"],
        fillsNull: [0, 1, 1, 1, "trap"],
        nullable: [1, 0, 0, 0, 0],
        nullableOther: Array(5).fill("trap"),
        nullValue: Array(5).fill(1),
        equalTypes: Array(5).fill(1),
      },
    );
  });

  it("on null where a later operand throws", () => {
    expectOnBoth(
      ({ box, values, thrown }) => {
        // Throws for an even input, else pushes the value.
        const orThrow = (type: ValType, value: NeutralInstr[]): NeutralInstr => ({
          op: "if",
          blockType: { kind: "val", type },
          then: value,
          else: [{ op: "value.null" }, { op: "throw", tagIdx: thrown }],
        });
        const isOdd: NeutralInstr[] = [INPUT, constant(1), { op: "i32.and" }];
        const caught = (access: NeutralInstr[]): NeutralInstr[] => [
          {
            op: "block",
            blockType: EMPTY,
            body: [
              { op: "try_table", blockType: EMPTY, body: access, catches: [{ kind: "catch_all", depth: 0 }] },
              constant(1),
              { op: "return" },
            ],
          },
          constant(7),
        ];
        const integer: NeutralInstr[] = [...isOdd, orThrow(I32, [constant(0)])];
        const value: NeutralInstr[] = [...isOdd, orThrow(VALUE, [{ op: "value.null" }])];
        const none: NeutralInstr = { op: "object.null", type: values };
        return {
          setsField: caught([{ op: "object.null", type: box }, ...integer, { op: "record.set", type: box, field: 0 }]),
          getsElement: caught([none, ...integer, { op: "sequence.get", type: values }, { op: "drop" }]),
          setsElement: caught([none, constant(0), ...value, { op: "sequence.set", type: values }]),
          fills: caught([none, constant(0), { op: "value.null" }, ...integer, { op: "sequence.fill", type: values }]),
          copies: caught([
            none,
            constant(0),
            none,
            constant(0),
            ...integer,
            { op: "sequence.copy", to: values, from: values },
          ]),
        };
      },
      Object.fromEntries(
        ["setsField", "getsElement", "setsElement", "fills", "copies"].map((name) => [
          name,
          [7, "trap", 7, "trap", "trap"],
        ]),
      ),
    );
  });

  it("on exceptions", () => {
    expectOnBoth(
      ({ box, thrown }) => {
        const throwBox: NeutralInstr[] = [
          INPUT,
          { op: "record.new", type: box },
          { op: "value.from_object" },
          { op: "throw", tagIdx: thrown },
        ];
        const throwIfOdd: NeutralInstr[] = [
          INPUT,
          constant(1),
          { op: "i32.and" },
          { op: "if", blockType: EMPTY, then: throwBox },
        ];
        return {
          catches: [
            {
              op: "block",
              blockType: { kind: "val", type: VALUE },
              body: [
                {
                  op: "try_table",
                  blockType: EMPTY,
                  body: throwIfOdd,
                  catches: [{ kind: "catch", tagIdx: thrown, depth: 0 }],
                },
                constant(100),
                { op: "return" },
              ],
            },
            { op: "value.to_object" },
            { op: "object.as", type: box },
            { op: "record.get", type: box, field: 0 },
          ],
          catchesAll: [
            {
              op: "block",
              blockType: EMPTY,
              body: [
                {
                  op: "try_table",
                  blockType: { kind: "val", type: I32 },
                  body: [...throwIfOdd, INPUT],
                  catches: [{ kind: "catch_all", depth: 0 }],
                },
                { op: "return" },
              ],
            },
            constant(-100),
          ],
        };
      },
      { catches: [100, 1, 100, 3, -1], catchesAll: [0, -100, 2, -100, -100] },
    );
  });

  it("on a record that has the structure of a string", () => {
    for (const backend of BACKENDS) {
      const { read } = run(backend, (tx) => {
        const string = tx.reserveType("string", createAnyStringType()).typeIndex;
        const tagged = tx.reserveType("tagged", {
          ...createAnyStringType(),
          name: "Tagged",
          role: undefined,
        }).typeIndex;
        const read = tx.reserveFunction("read", "read", { params: [I32], results: [I32] });
        tx.freezeReservations();
        tx.defineExport("export:read", "read", read);
        const body: NeutralInstr[] = [
          INPUT,
          { op: "record.new", type: tagged },
          { op: "record.get", type: tagged, field: 0 },
        ];
        tx.fillFunction(read, { locals: [], body });
      });
      expect(
        INPUTS.map((n) => read!(n)),
        backend,
      ).toEqual(INPUTS);
    }
  });

  it("in a program whose only object operation starts a global", () => {
    for (const backend of BACKENDS) {
      const { read } = run(backend, (tx) => {
        const nothing = tx.reserveGlobal("nothing", "nothing", FUNCTION, false);
        const read = tx.reserveFunction("read", "read", { params: [I32], results: [I32] });
        tx.freezeReservations();
        tx.fillGlobal(nothing, [{ op: "function.null" }]);
        tx.defineExport("export:read", "read", read);
        tx.fillFunction(read, { locals: [], body: [INPUT] });
      });
      expect(read!(3), backend).toBe(3);
    }
  });
});

describe("#8405 the linear backend refuses", () => {
  it("a caught value that its label takes in another carrier", () => {
    const build = (tx: PhysicalModuleReservations): void => {
      const box = tx.reserveType("box", {
        kind: "struct",
        name: "box",
        fields: [{ name: "x", type: I32, mutable: true }],
      }).typeIndex;
      tx.reserveTag("boxed", { params: [nullable(box)], results: [] }, { kind: "defined", name: "boxed" });
      const caught = tx.reserveFunction("caught", "caught", { params: [], results: [OBJECT] });
      tx.freezeReservations();
      const body: NeutralInstr[] = [
        { op: "object.null", type: box },
        { op: "throw", tagIdx: 0 },
      ];
      const attempt: NeutralInstr = {
        op: "try_table",
        blockType: EMPTY,
        body,
        catches: [{ kind: "catch", tagIdx: 0, depth: 0 }],
      };
      tx.defineExport("export:caught", "caught", caught);
      tx.fillFunction(caught, { locals: [], body: [attempt, { op: "unreachable" }] });
    };
    expect(() => run("linear", build)).toThrow("a catch does not deliver what its label takes");
  });
});
