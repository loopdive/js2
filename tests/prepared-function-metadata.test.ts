// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { sharedFunctionMetadata } from "../src/backend/wasmgc/program/function-metadata.js";
import { globalGet, i32Const, localGet } from "../src/runtime/wasmgc/values/emit-idioms.js";

it("shares only arguments that are all constant", () => {
  const name = { name: "name", mutable: false, type: { kind: "i32" as const }, init: [i32Const(8)] };
  const shared = sharedFunctionMetadata([name, { ...name, name: "other", mutable: true }], 3);
  for (const args of [
    [globalGet(1), i32Const(2)],
    [globalGet(0), localGet(1)],
  ])
    expect(shared.share(args, 4)).toBeUndefined();
  expect(shared.globals).toHaveLength(2);
  const args = [globalGet(0), i32Const(2)];
  expect(shared.share(args, 4)).toEqual([
    { op: "object.as", type: 3 },
    globalGet(2),
    { op: "record.set", type: 3, field: 2 },
  ]);
  expect(shared.globals[2]).toMatchObject({ mutable: false, init: [...args, { op: "record.new", type: 4 }] });
});
