// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #10785 — what a library asks of a program is data of the program on linear memory, not code.
import { describe, expect, it } from "vitest";
import { lowerToLinearMemory } from "../src/backend/linear/module-lowering.js";
import { type CompiledLibrary, withValuesFromStart } from "../src/compiler/program-library.js";
import { emitBinary } from "../src/emit/binary.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { constant, I32, instantiate, type NeutralModule, neutralModule, nullable } from "./helpers/neutral-programs.js";

const [LIST, READ, START] = [0, 1, 2];
const LIBRARY = { types: 2, functions: 2, globals: 2 };
/** The library's functions, one of the program's own with a name of the compiler's, and what the compiler adds. */
const [SUM, INIT, NAMESAKE, VALUES, MAIN] = [0, 1, 2, 3, 4];
/** The list that the program fills in, one of the library's own, and one of the program that the first is made of. */
const [ASKED, OWN, OF_PROGRAM] = [0, 1, 2];
const listOf = (...values: number[]): NeutralInstr[] => [
  ...values.map(constant),
  { op: "sequence.new_fixed", type: LIST, length: values.length },
];
const firstOf = (list: number): NeutralInstr[] => [
  { op: "global.get", index: list },
  constant(0),
  { op: "sequence.get", type: LIST },
];
const global = (name: string, init: NeutralInstr[], mutable = false) => ({
  name,
  type: nullable(LIST),
  mutable,
  init,
});
const defined = (name: string, typeIdx: number, body: NeutralInstr[]) => ({
  name,
  typeIdx,
  body,
  locals: [],
  exported: false,
});

/** Its start stores a list with the elements `asked`, or the program's own list. */
function programWith(asked: number[] | undefined): NeutralModule {
  const value: NeutralInstr[] = asked ? listOf(...asked) : [{ op: "global.get", index: OF_PROGRAM }];
  return {
    ...neutralModule(),
    types: [
      { kind: "array", name: "list", element: I32, mutable: true },
      { kind: "func", params: [], results: [I32] },
      { kind: "func", params: [], results: [] },
    ],
    globals: [
      global("asked", [{ op: "object.null", type: LIST }], true),
      global("own", listOf(30)),
      global("of the program", listOf(5)),
    ],
    functions: [
      defined("read", READ, [...firstOf(ASKED), ...firstOf(OWN), { op: "i32.add" }]),
      defined("__library_init", START, []),
      defined("__library_values", READ, [constant(7)]),
      defined("__library_values", START, [...value, { op: "global.set", index: ASKED }]),
      defined("main", START, [
        { op: "call", funcIdx: VALUES },
        { op: "call", funcIdx: INIT },
      ]),
    ],
    startFuncIdx: MAIN,
    exports: [
      { name: "read", desc: { kind: "func", index: SUM } },
      { name: "namesake", desc: { kind: "func", index: NAMESAKE } },
    ],
  };
}
const resource = (key: string, kind: "function" | "global") => ({ key, kind, name: key });
const WHOLE = {
  prefix: {
    types: programWith([]).types.slice(0, LIBRARY.types),
    resources: [
      resource("read", "function"),
      resource("physical:library-startup", "function"),
      resource("asked", "global"),
      resource("own", "global"),
    ],
  },
} as unknown as CompiledLibrary;
const lowered = (asked?: number[], library = WHOLE) =>
  lowerToLinearMemory(withValuesFromStart(programWith(asked), library), { library: LIBRARY });

describe("#10785 what a library asks of a program", () => {
  it.each([
    [[12, 13], 42],
    [undefined, 35],
  ])("is there without a start: %j", (asked, sum) => {
    const program = lowered(asked);
    expect(program.functions[VALUES]!.body).toEqual([]);
    const { read, namesake } = instantiate(emitBinary(program));
    expect([read!(), namesake!()]).toEqual([sum, 7]);
  });

  it("moves nothing that the library's code names", () => {
    expect(lowered([1, 2, 3, 4]).functions[0]).toEqual(lowered().functions[0]);
  });

  it("is stored by the start of the first of several parts", () => {
    const part = { isFirst: true, isLast: true, replacedGlobals: [] };
    const program = lowered([12], { ...WHOLE, part });
    expect(program.functions[VALUES]!.body).not.toEqual([]);
    expect(instantiate(emitBinary(program)).read!()).toBe(42);
  });
});
