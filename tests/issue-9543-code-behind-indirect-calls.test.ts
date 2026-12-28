// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9543) The code a started module keeps, and the functions the playground's development server hands on. */
import { expect, it } from "vitest";
import * as bundled from "../scripts/compiler-bundle-entry.js";
import type { PhysicalModuleStorage } from "../src/wasm/physical/module-reservations.js";
import { packModule, unpackModule } from "../src/wasm/physical/packed-code.js";
import { isDropped, LiveCode } from "../src/wasm/physical/started-module.js";
import { playgroundImports } from "../website/playground/vite-plugin-compiler-bundle.js";

const i32 = { kind: "i32" } as const;
const f64 = { kind: "f64" } as const;

it("keeps the functions of a table that an indirect call can reach", () => {
  const fn = (name: string, typeIdx: number, body: unknown[]) => ({ name, typeIdx, locals: [], body, exported: false });
  const module = {
    imports: [],
    types: [
      { kind: "func", params: [], results: [] },
      { kind: "func", params: [i32], results: [i32] },
      { kind: "func", params: [f64], results: [f64] },
      { kind: "func", params: [{ ...i32, boolean: true }], results: [i32] },
    ],
    functions: [
      fn("start", 0, [{ op: "call_indirect", typeIdx: 1, tableIdx: 0 }]),
      fn("same type", 1, [{ op: "nop" }]),
      fn("other type", 2, [{ op: "nop" }]),
      fn("equal type", 3, [{ op: "nop" }]),
    ],
    elements: [{ tableIdx: 0, offset: [], funcIndices: [1, 2, 3] }],
    funcOrdinalToPosition: [],
  } as unknown as PhysicalModuleStorage;
  const packed = packModule(module, false);
  const live = new LiveCode(packed);
  live.reach(0);
  while (live.next());
  expect(
    unpackModule({ ...packed, functions: live.withoutOthers() })
      .functions.filter(isDropped)
      .map(({ name }) => name),
  ).toEqual(["other type"]);
});

it("bundles every function that the playground imports from the compiler", () => {
  expect(playgroundImports().filter((name) => !(name in bundled))).toEqual([]);
});
