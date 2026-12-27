// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #10160 — a library's code for linear memory is the same in every program on it.
import { describe, expect, it } from "vitest";
import { ROOM } from "../src/backend/linear/library-part.js";
import { lowerToLinearMemory } from "../src/backend/linear/module-lowering.js";
import { emitBinary } from "../src/emit/binary.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { I32, INPUT, type NeutralModule, constant, instantiate, neutralModule } from "./helpers/neutral-programs.js";

const ANY = { kind: "anyref" } as const;
const FUNCTION = { kind: "funcref" } as const;
const ADD: NeutralInstr = { op: "i32.add" };

const RECORD = 0;
const HANDLER = 1;
const OTHER = 4;
const LIBRARY = { types: 5, functions: 4, globals: 0 };
const [IS_RECORD, IS_HANDLER, CALL_OWN, OWN] = [0, 1, 2, 3];

const defined = (name: string, typeIdx: number, body: NeutralInstr[]) => ({
  name,
  typeIdx,
  body,
  locals: [],
  exported: false,
});
const record = (name: string, fields: number, superTypeIdx: number) => ({
  kind: "struct" as const,
  name,
  superTypeIdx,
  fields: Array.from({ length: fields }, (_, i) => ({
    name: `f${i}`,
    type: I32,
    mutable: true,
  })),
});

/**
 * A library that tests for its record and its function type, and a program with `records` types below the one and
 * `handlers` functions of the other. `count` answers how many the library recognizes of these and of two that are neither.
 */
function programWith(records: number, handlers: number): NeutralModule {
  const firstRecord = LIBRARY.types;
  const firstHandler = LIBRARY.functions;
  const count: NeutralInstr[] = [
    // Neither a record of another type nor a function of one, which only the program makes a value of.
    constant(0),
    { op: "record.new", type: OTHER },
    { op: "call", funcIdx: IS_RECORD },
    { op: "function.value", function: IS_RECORD },
    { op: "call", funcIdx: IS_HANDLER },
    ADD,
    ...Array.from({ length: records }, (_, i): NeutralInstr[] => [
      ...Array.from({ length: i + 1 }, () => constant(i)),
      { op: "record.new", type: firstRecord + i },
      { op: "call", funcIdx: IS_RECORD },
      ADD,
    ]).flat(),
    ...Array.from({ length: handlers }, (_, i): NeutralInstr[] => [
      { op: "function.value", function: firstHandler + i },
      { op: "call", funcIdx: IS_HANDLER },
      ADD,
    ]).flat(),
  ];
  const lastHandler: NeutralInstr[] = [
    INPUT,
    { op: "function.value", function: firstHandler + handlers - 1 },
    { op: "function.call", type: HANDLER },
  ];
  return {
    ...neutralModule(),
    types: [
      record("record", 0, -1),
      { kind: "func", params: [I32], results: [I32] },
      { kind: "func", params: [ANY], results: [I32] },
      { kind: "func", params: [FUNCTION], results: [I32] },
      record("other", 1, -1),
      ...Array.from({ length: records }, (_, i) => record(`record${i}`, i + 1, RECORD)),
    ],
    functions: [
      defined("isRecord", 2, [INPUT, { op: "object.is", type: RECORD }]),
      defined("isHandler", 3, [INPUT, { op: "object.is", type: HANDLER }]),
      defined("callOwn", HANDLER, [
        INPUT,
        { op: "function.value", function: OWN },
        { op: "function.call", type: HANDLER },
      ]),
      defined("own", HANDLER, [INPUT, constant(100), ADD]),
      ...Array.from({ length: handlers }, (_, i) => defined(`handler${i}`, HANDLER, [INPUT, constant(i), ADD])),
      defined("count", HANDLER, count),
      defined("lastHandler", HANDLER, lastHandler),
    ],
    exports: [
      { name: "callOwn", desc: { kind: "func", index: CALL_OWN } },
      { name: "count", desc: { kind: "func", index: firstHandler + handlers } },
      {
        name: "lastHandler",
        desc: { kind: "func", index: firstHandler + handlers + 1 },
      },
    ],
  };
}

const lowered = (records: number, handlers: number) =>
  lowerToLinearMemory(programWith(records, handlers), { library: LIBRARY });
const libraryCode = (records: number, handlers: number) => {
  const { functions, tables } = lowered(records, handlers);
  return {
    tables,
    bodies: functions.slice(0, LIBRARY.functions).map(({ body }) => body),
  };
};

describe("#10160 numbers of a library for linear memory", () => {
  it("are the same however much a program adds", () => {
    expect(libraryCode(7, 5)).toEqual(libraryCode(1, 1));
    expect(libraryCode(ROOM.types, ROOM.functions)).toEqual(libraryCode(1, 1));
  });

  it.each([
    [1, 1],
    [ROOM.types, ROOM.functions],
    [ROOM.types + 1, 1],
    [1, ROOM.functions + 1],
  ])("serve %i types and %i functions of the program", (records, handlers) => {
    const { callOwn, count, lastHandler } = instantiate(emitBinary(lowered(records, handlers)));
    expect(count!(0)).toBe(records + handlers);
    expect(callOwn!(5)).toBe(105);
    expect(lastHandler!(5)).toBe(5 + handlers - 1);
  });
});
