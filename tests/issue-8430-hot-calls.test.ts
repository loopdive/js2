// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { emitBinary } from "../src/emit/binary.js";
import { createEmptyModule, type Instr } from "../src/ir/types.js";
import { applyWasmBranchProfile, inspectWasmCode } from "../src/emit/branch-hints.js";
import { codeImmediates } from "../src/wasm/code-immediates.js";
import { recordBranchProfile } from "./dogfood/wasmgc-cold-if.js";

const i32 = { kind: "i32" } as const;
const empty = { kind: "empty" } as const;
const get = (index: number): Instr => ({ op: "local.get", index });
const set = (index: number): Instr => ({ op: "local.set", index });
const n = (value: number): Instr => ({ op: "i32.const", value });
const call = (funcIdx: number): Instr => ({ op: "call", funcIdx });
const add: Instr = { op: "i32.add" };

function fixture(body: Instr[], pair = false) {
  const m = createEmptyModule();
  m.types.push(
    { kind: "func", params: [i32], results: [i32] },
    { kind: "func", params: [i32, i32], results: pair ? [i32, i32] : [i32] },
  );
  m.globals.push({ name: "count", type: i32, mutable: true, init: [n(0)] });
  m.functions.push(
    {
      name: "run",
      typeIdx: 0,
      exported: true,
      locals: [{ name: "sum", type: i32 }],
      body: [
        {
          op: "loop",
          blockType: empty,
          body: [
            get(1),
            get(0),
            n(3),
            call(1),
            ...(pair ? [{ op: "i32.sub" } as Instr] : []),
            add,
            set(1),
            get(0),
            n(1),
            { op: "i32.sub" },
            { op: "local.tee", index: 0 },
            { op: "br_if", depth: 0 },
          ],
        },
        get(1),
      ],
    },
    { name: "helper", typeIdx: 1, locals: [{ name: "scratch", type: i32 }], body },
  );
  m.exports.push(
    { name: "run", desc: { kind: "func", index: 0 } },
    { name: "count", desc: { kind: "global", index: 0 } },
  );
  return emitBinary(m);
}
function instance(binary: Uint8Array) {
  return new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource)).exports as {
    run: (n: number) => number;
    count: WebAssembly.Global;
  };
}
const run = (e: WebAssembly.Exports) => (e.run as CallableFunction)(80);
function profile(bytes: Uint8Array) {
  return recordBranchProfile(bytes, [run, run], undefined, true, true);
}
function calls(bytes: Uint8Array) {
  return inspectWasmCode(bytes, false).functions[0]!.refs.filter((r) => r.kind === "func").length;
}

it("resets the copied frame in a loop and preserves a live stack prefix and each effect", () => {
  const bytes = fixture([
    { op: "global.get", index: 0 },
    n(1),
    add,
    { op: "global.set", index: 0 },
    get(0),
    n(1),
    { op: "i32.gt_s" },
    { op: "if", blockType: empty, then: [n(7), set(2), get(0), get(1), { op: "i32.mul" }, { op: "return" }] },
    get(2),
  ]);
  const p = profile(bytes);
  expect(p.hotCalls).toHaveLength(1);
  const result = applyWasmBranchProfile(bytes, JSON.parse(JSON.stringify(p)));
  expect([calls(bytes), calls(result.binary)]).toEqual([1, 0]);
  const e = instance(result.binary);
  expect([e.run(3), e.run(1), e.run(4), e.count.value]).toEqual([15, 0, 27, 8]);
});

// The caller and these fixtures use no i32.const 0 of their own.
function zeroInitializers(bytes: Uint8Array) {
  const code = inspectWasmCode(bytes, false).parts.find((part) => part.id === 10)!.payload;
  let count = 0;
  codeImmediates(
    code,
    (off, op, _sub, fn) => {
      if (fn === 0 && op === 0x41 && code[off + 1] === 0) count++;
    },
    false,
  );
  return count;
}

it("omits a reset when both arms overwrite the same scratch before the join", () => {
  const bytes = fixture([
    get(0),
    n(1),
    { op: "i32.and" },
    { op: "if", blockType: empty, then: [n(7), set(2)], else: [get(1), { op: "local.tee", index: 2 }, { op: "drop" }] },
    get(2),
  ]);
  const { binary } = applyWasmBranchProfile(bytes, profile(bytes));
  expect([calls(binary), zeroInitializers(binary), instance(binary).run(3)]).toEqual([0, 0, 17]);
});

it("resets a reused slot when a branch skips the write even on an untrained path", () => {
  const bytes = fixture([
    {
      op: "block",
      blockType: empty,
      body: [get(0), n(81), { op: "i32.eq" }, { op: "br_if", depth: 0 }, get(0), set(2)],
    },
    get(2),
  ]);
  const { binary } = applyWasmBranchProfile(bytes, profile(bytes));
  expect([calls(binary), zeroInitializers(binary)]).toEqual([0, 1]);
  // Training stops at 80. At 81 the previous iteration's 82 must not survive.
  expect(instance(binary).run(82)).toBe(82 + (80 * 81) / 2);
});

it("keeps the result order on an early multi-value return and on a branch to the function label", () => {
  const bytes = fixture(
    [
      get(0),
      n(2),
      { op: "i32.eq" },
      { op: "if", blockType: empty, then: [n(100), get(0), { op: "return" }] },
      get(0),
      get(1),
      { op: "br", depth: 0 },
    ],
    true,
  );
  const { binary } = applyWasmBranchProfile(bytes, profile(bytes));
  expect(calls(binary)).toBe(0);
  expect(instance(binary).run(3)).toBe(96);
});

it("leaves cold, untrained and stale sites alone and rejects invalid feedback", () => {
  const bytes = fixture([get(0), get(1), add]);
  const p = profile(bytes);
  const [j, off, target] = p.hotCalls![0]!;
  const cold = recordBranchProfile(bytes, [run, (e) => (e.run as CallableFunction)(2)], undefined, false, true);
  expect(cold.hotCalls).toBeUndefined();
  expect(recordBranchProfile(bytes, [run, run]).hotCalls).toBeUndefined();
  for (const site of [
    [j, off + 1, target],
    [j, off, j],
    [j + 100, off, target],
  ] as const)
    expect(calls(applyWasmBranchProfile(bytes, { ...p, hotCalls: [site] }).binary)).toBe(1);
  expect(() => applyWasmBranchProfile(bytes, { ...p, hotCalls: [[0, -1, 1]] })).toThrow(/invalid Wasm branch profile/);
});

it("retains tail transfers in the original callee", () => {
  const bytes = fixture([
    get(0),
    n(1),
    { op: "i32.gt_s" },
    { op: "if", blockType: empty, then: [n(1), get(1), { op: "return_call", funcIdx: 1 }] },
    get(1),
  ]);
  const p = profile(bytes);
  expect(p.hotCalls).toHaveLength(1);
  const { binary } = applyWasmBranchProfile(bytes, p);
  expect(calls(binary)).toBe(1);
  expect(instance(binary).run(4)).toBe(12);
});

it("stops mutually recursive expansion at the active frame and keeps all remaining recursion", () => {
  const m = createEmptyModule();
  m.types.push({ kind: "func", params: [i32], results: [i32] });
  for (const id of [0, 1])
    m.functions.push({
      name: id ? "step" : "run",
      typeIdx: 0,
      locals: [],
      body: [
        get(0),
        {
          op: "if",
          blockType: empty,
          then: [get(0), n(1), { op: "i32.sub" }, call(1 - id), n(1 + id), add, { op: "return" }],
        },
        n(0),
      ],
    });
  m.exports.push({ name: "run", desc: { kind: "func", index: 0 } });
  const bytes = emitBinary(m);
  const p = profile(bytes);
  expect(p.hotCalls).toHaveLength(2);
  const { binary } = applyWasmBranchProfile(bytes, p);
  expect(
    inspectWasmCode(binary, false).functions.map((f) => f.refs.filter((r) => r.kind === "func").map((r) => r.value)),
  ).toEqual([[0], [1]]);
  expect(instance(binary).run(5)).toBe(7);
});

it("declines an unsupported vector frame without losing other calls in the same caller", () => {
  const m = createEmptyModule();
  m.types.push({ kind: "func", params: [i32], results: [i32] });
  m.functions.push(
    { name: "run", typeIdx: 0, locals: [], body: [get(0), call(1), get(0), call(2), add] },
    { name: "scalar", typeIdx: 0, locals: [], body: [get(0), n(1), add] },
    { name: "vector", typeIdx: 0, locals: [{ name: "unused", type: { kind: "v128" } }], body: [get(0)] },
  );
  m.exports.push({ name: "run", desc: { kind: "func", index: 0 } });
  const bytes = emitBinary(m);
  const workload = (e: WebAssembly.Exports) => {
    for (let i = 0; i < 80; i++) run(e);
  };
  const p = recordBranchProfile(bytes, [workload, workload], undefined, false, true);
  expect(p.hotCalls).toHaveLength(2);
  const { binary } = applyWasmBranchProfile(bytes, p);
  expect([calls(bytes), calls(binary), instance(binary).run(9)]).toEqual([2, 1, 19]);
});

it("ignores stale feedback on a named module with no functions or types", () => {
  const bytes = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0, 10, 1, 0, 0, 5, 4, 110, 97, 109, 101);
  expect(
    applyWasmBranchProfile(bytes, { schema: "wasmgc-branch-hints-v1", functions: [], hotCalls: [[0, 1, 1]] }).binary,
  ).toEqual(bytes);
});
