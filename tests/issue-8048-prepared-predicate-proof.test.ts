// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { predicateShape } from "../src/backend/wasmgc/program/predicate-entries.js";
import { createEmptyModule, type Instr, type ValType } from "../src/ir/types.js";
import { STABLE_FUNC_BASE } from "../src/wasm/physical/function-handles.js";

const ref: ValType = { kind: "anyref" };
const bit: ValType = { kind: "i32" };
const empty = { kind: "empty" } as const;
const nil: Instr = { op: "ref.null.eq" };
const drop: Instr = { op: "drop" };
const check: Instr = { op: "call", funcIdx: 0 };
const test = (index: number): Instr[] => [{ op: "local.get", index }, check];
const boxed: Instr[] = [{ op: "i32.const", value: 1 }, { op: "call", funcIdx: 1 }, { op: "return" }];
const block = (body: Instr[]): Instr => ({ op: "block", blockType: { kind: "val", type: ref }, body });

function shape(body: Instr[]) {
  const mod = createEmptyModule();
  mod.types.push(
    { kind: "func", params: [ref], results: [bit] },
    { kind: "func", params: [bit], results: [ref] },
    { kind: "func", params: [ref, ref, ref, ref], results: [ref] },
    { kind: "func", params: [], results: [] },
  );
  mod.tags.push({ name: "exception", typeIdx: 3 });
  mod.functions.push(
    { name: "check", typeIdx: 0, locals: [], exported: false, body: [{ op: "unreachable" }] },
    { name: "box", typeIdx: 1, locals: [], exported: false, body: [{ op: "unreachable" }] },
    { name: "method", typeIdx: 2, locals: [], exported: false, body },
  );
  mod.declaredFuncRefs.push(2);
  // The helper handles were reserved in the opposite order from their physical calls.
  mod.funcOrdinalToPosition.push(1, 0);
  return predicateShape(mod, body, 2, { check: STABLE_FUNC_BASE + 1, box: STABLE_FUNC_BASE });
}

it("revisits a shared branch when its target changes from a local block to the function label", () => {
  const shared: Instr[] = [nil, ...test(1), { op: "br_if", depth: 1 }];
  const deep = block([block(shared)]);
  expect(shape([deep, drop, ...boxed])?.consumes(check)).toBe(true);
  expect(shape([deep, drop, block(shared), drop, ...boxed])?.result).toBe(false);
  expect(shape([nil, ...test(1), { op: "br_if", depth: 0 }, drop, ...boxed])?.result).toBe(false);
  const table = block([nil, ...test(1), { op: "br_table", targets: [0], defaultDepth: 1 }]);
  expect(shape([table, drop, ...boxed])?.result).toBe(false);
});

it("leaves direct and indirect tail cycles on the original ABI even with a truth-only parameter", () => {
  const tails: Instr[][] = [
    [{ op: "return_call", funcIdx: 2 }],
    [
      { op: "ref.func", funcIdx: 2 },
      { op: "return_call_ref", typeIdx: 2 },
    ],
  ];
  for (const tail of tails) {
    const then = [nil, nil, nil, nil, ...tail];
    expect(shape([...test(1), { op: "if", blockType: empty, then }, ...boxed])).toBeUndefined();
  }
});

it("keeps an unboxed return or fallthrough intact while still projecting a truth-only input", () => {
  const mixed = shape([...test(1), { op: "if", blockType: empty, then: [nil, { op: "return" }] }, ...boxed]);
  expect(mixed?.parameters).toEqual(new Set([1]));
  expect(mixed?.consumes(check)).toBe(false);
  expect(shape([...test(1), { op: "if", blockType: empty, then: boxed }, nil])?.result).toBe(false);
});

it("excludes self, hidden context, written and value-observed parameters", () => {
  const uses: Instr[][] = [
    [nil, { op: "local.set", index: 2 }],
    [nil, { op: "local.tee", index: 2 }, drop],
    [{ op: "local.get", index: 2 }, drop],
  ];
  for (const use of uses) {
    const reads = [0, 1, 2, 3].flatMap((i) => [...test(i), drop]);
    expect(shape([...reads, ...use, ...boxed])?.parameters).toEqual(new Set([1]));
  }
});

it("visits catch uses, refuses handler exits and requires at least one normal return", () => {
  const caught: Instr = {
    op: "try",
    blockType: empty,
    body: [{ op: "throw", tagIdx: 0 }],
    catches: [],
    catchAll: [{ op: "local.get", index: 2 }, drop],
  };
  expect(shape([...test(2), drop, caught, ...boxed])).toBeUndefined();
  const handler: Instr = { op: "try_table", blockType: empty, body: [], catches: [{ kind: "catch_all", depth: 0 }] };
  expect(shape([{ op: "block", blockType: empty, body: [handler] }, ...boxed])).toBeUndefined();
  expect(shape([{ op: "unreachable" }])).toBeUndefined();
  expect(shape([...test(1), { op: "if", blockType: empty, then: boxed }, { op: "unreachable" }])?.result).toBe(true);
});
