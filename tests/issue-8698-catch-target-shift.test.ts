// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8698 — a `try_table` whose catch leaves the region a second `try_table` is built around: its target moves by the
// labels the scaffold adds, once.
import { expect, it } from "vitest";
import { emitBinary } from "../src/emit/binary.js";
import { createEmptyModule } from "../src/ir/types.js";
import type { Instr } from "../src/wasm/model/instructions.js";
import { buildStandardTryTable } from "../src/wasm/physical/exception-control.js";

const EMPTY = { kind: "empty" } as const;
const answer = (value: number): Instr[] => [
  { op: "i32.const", value },
  { op: "local.set", index: 0 },
];

/** `run()` of a body that throws in a `try_table` whose catch leaves the region for the block around the scaffold. */
function run(scaffold: (inner: Instr) => Instr): number {
  const module = createEmptyModule();
  module.types.push({ kind: "func", name: "thrown", params: [], results: [] });
  module.types.push({ kind: "func", name: "run", params: [], results: [{ kind: "i32" }] });
  module.tags.push({ name: "thrown", typeIdx: 0 });
  // The block `run` leaves to is the first label outside the region the scaffold is built around.
  const inner: Instr = {
    op: "try_table",
    blockType: EMPTY,
    body: [{ op: "throw", tagIdx: 0 }],
    catches: [{ kind: "catch_all", depth: 1 }],
  };
  module.functions.push({
    name: "run",
    typeIdx: 1,
    locals: [{ name: "answer", type: { kind: "i32" } }],
    body: [
      ...answer(1),
      { op: "block", blockType: EMPTY, body: [scaffold(inner), ...answer(2)] },
      { op: "local.get", index: 0 },
    ],
    exported: true,
  });
  module.exports.push({ name: "run", desc: { kind: "func", index: 0 } });
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(emitBinary(module) as BufferSource));
  return (exports.run as () => number)();
}

it("a catch in the protected region leaves it past the handlers", () => {
  const handlers = [{ kind: "catch_all" as const, body: answer(3) }];
  expect(run((inner) => buildStandardTryTable(EMPTY, [inner], handlers))).toBe(1);
});

it("a catch in a handler leaves the scaffold past the handlers that follow it", () => {
  const first = (inner: Instr) => ({ kind: "catch" as const, tagIdx: 0, body: [inner] });
  const last = { kind: "catch_all" as const, body: answer(3) };
  const body: Instr[] = [{ op: "throw", tagIdx: 0 }];
  expect(run((inner) => buildStandardTryTable(EMPTY, body, [first(inner), last]))).toBe(1);
});
