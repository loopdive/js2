// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #9840 — the bodies of a compiled library, stored for programs in linear memory.
import { expect, it } from "vitest";
import { LibraryBodies } from "../src/compiler/library-bodies.js";
import { createEmptyModule } from "../src/ir/types.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { neutralProgram } from "../src/wasm/physical/neutral-program.js";

const I32 = { kind: "i32" } as const;
const moduleWith = (body: NeutralInstr[], init: NeutralInstr[]) => ({
  ...neutralProgram(createEmptyModule()),
  functions: [{ name: "f", typeIdx: 0, locals: [{ name: "", type: I32 }], body, exported: false }],
  globals: [{ name: "g", type: I32, mutable: false, init }],
});

it("gives a program the library's bodies, with each number as it was", () => {
  const numbers = [NaN, Infinity, -Infinity, -0, 0, 0.1].map((value) => ({ op: "f64.const", value }) as const);
  const drop = { op: "drop" } as const;
  const inner: NeutralInstr[] = [{ op: "i64.const", value: -(2n ** 63n) }, drop, { op: "br", depth: 0 }];
  const body: NeutralInstr[] = [
    ...numbers.flatMap((number) => [number, drop]),
    { op: "local.get", index: 0 },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: inner,
      else: [{ op: "loop", blockType: { kind: "empty" }, body: [] }],
    },
  ];
  const init: NeutralInstr[] = [{ op: "i32.const", value: 7 }];
  const library = moduleWith(body, init);
  const own = moduleWith([drop], [{ op: "i32.const", value: 8 }]);
  const program = {
    ...own,
    functions: [...moduleWith([], []).functions, ...own.functions],
    globals: [...moduleWith([], []).globals, ...own.globals],
  };
  const placed = new LibraryBodies(LibraryBodies.of(library).text).putInto(program, library.globals.length);
  expect(placed.functions).toEqual([...library.functions, ...own.functions]);
  expect(placed.globals).toEqual([...library.globals, ...own.globals]);
});
