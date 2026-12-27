// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { sharedFunctionMetadata } from "../src/backend/wasmgc/program/function-metadata.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { globalGet, i32Const, localGet } from "../src/runtime/wasmgc/values/emit-idioms.js";

it("moves only a complete constant initializer tail and leaves the closure expression in place", () => {
  const name = { name: "name", mutable: false, type: { kind: "i32" as const }, init: [i32Const(8)] };
  const shared = sharedFunctionMetadata([name, { ...name, name: "other", mutable: true }], 3);
  const site = { type: 4, width: 2 };
  for (const tail of [[globalGet(1), i32Const(2)], [globalGet(0), localGet(1)], [i32Const(1)]]) {
    const out = [...tail];
    expect(shared.store(out, site)).toBe(false);
    expect(out).toEqual(tail);
  }
  expect(shared.globals).toHaveLength(2);
  const args = [globalGet(0), i32Const(2)];
  const out: NeutralInstr[] = [localGet(0), ...args];
  expect(shared.store(out, site)).toBe(true);
  expect(shared.globals[2]).toMatchObject({ mutable: false, init: [...args, { op: "record.new", type: 4 }] });
  expect(out).toEqual([
    localGet(0),
    { op: "object.as", type: 3 },
    globalGet(2),
    { op: "record.set", type: 3, field: 2 },
  ]);
});
