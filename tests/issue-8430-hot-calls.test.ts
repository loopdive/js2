// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { emitBinary } from "../src/emit/binary.js";
import { createEmptyModule, type Instr } from "../src/ir/types.js";
import { readBranchHints } from "../src/emit/branch-hint-section.js";
import { WasmEncoder } from "../src/emit/encoder.js";
import { customName } from "../src/emit/cold-arm-types.js";
import { inlineHotCalls, hottestOutlinedCalls, type InlineProbe } from "../src/emit/hot-calls.js";
import {
  type Direction,
  applyWasmBranchProfile,
  inspectWasmCode,
  withoutBranchHints,
} from "../src/emit/branch-hints.js";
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
    { name: "helper", exported: false, typeIdx: 1, locals: [{ name: "scratch", type: i32 }], body },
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
      exported: id === 0,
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
    { name: "run", exported: true, typeIdx: 0, locals: [], body: [get(0), call(1), get(0), call(2), add] },
    { name: "scalar", exported: false, typeIdx: 0, locals: [], body: [get(0), n(1), add] },
    {
      name: "vector",
      exported: false,
      typeIdx: 0,
      locals: [{ name: "unused", type: { kind: "v128" } }],
      body: [get(0)],
    },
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

it("copies a hot residual body with its hints and preserves the untrained effect once", () => {
  const bytes = fixture([
    get(0),
    n(6000),
    { op: "i32.eq" },
    {
      op: "if",
      blockType: empty,
      then: [
        ...Array.from({ length: 300 }, () => [n(1), set(2)]).flat(),
        { op: "global.get", index: 0 },
        n(1),
        add,
        { op: "global.set", index: 0 },
      ],
    },
    get(2),
  ]);
  const hot = (e: WebAssembly.Exports) => (e.run as CallableFunction)(5000);
  const p = recordBranchProfile(bytes, [hot, hot], undefined, true, true);
  expect(p.hotCalls).toBeUndefined();
  expect(p.outlinedCalls).toHaveLength(1);
  expect(recordBranchProfile(bytes, [hot, run], undefined, true, true).outlinedCalls).toBeUndefined();
  const { binary } = applyWasmBranchProfile(bytes, JSON.parse(JSON.stringify(p)));
  const e = instance(binary);
  expect([e.run(6001), e.run(1), e.count.value]).toEqual([1, 0, 1]);
  const { functions } = inspectWasmCode(withoutBranchHints(binary));
  const caller = functions[0]!;
  const hints = readBranchHints(new WebAssembly.Module(binary as BufferSource)).get(0);
  expect(hints).toEqual(caller.offsets.map((offset, i) => ({ offset, usually: i })));
  expect(caller.offsets).toHaveLength(2);
  const [j, off, target] = p.outlinedCalls![0]!;
  const stale = applyWasmBranchProfile(bytes, { ...p, outlinedCalls: [[j, off + 1, target]] });
  expect(stale.binary).toEqual(applyWasmBranchProfile(bytes, { ...p, outlinedCalls: [] }).binary);
  expect(() => applyWasmBranchProfile(bytes, { ...p, outlinedCalls: [[j, -1, target]] })).toThrow(
    /invalid Wasm branch profile/,
  );
});

it("ranks only copyable callees and preserves nested hints across a rejected copy", () => {
  const m = createEmptyModule();
  m.types.push({ kind: "func", params: [i32], results: [i32] });
  const pad = (size: number) => Array.from({ length: size }, (): Instr => ({ op: "nop" }));
  const branch = (then: Instr[]): Instr => ({ op: "if", blockType: empty, then });
  const addFn = (name: string, body: Instr[], vector = false) =>
    m.functions.push({
      name,
      exported: name === "run" || name === "busy",
      typeIdx: 0,
      body,
      locals: vector ? [{ name: "unused", type: { kind: "v128" } }] : [],
    });
  addFn("run", [get(0), call(3), call(1), n(0), branch([n(99), { op: "return" }])]);
  addFn("second", [
    ...pad(850),
    get(0),
    { op: "i32.eqz" },
    branch([...pad(64), get(0), branch([n(0), set(0)])]),
    get(0),
    call(2),
    get(0),
    branch([n(55), { op: "return" }]),
  ]);
  addFn("third", [...pad(900), get(0), branch([n(4), { op: "return" }]), get(0)]);
  addFn("large", [...pad(4096), get(0)]);
  addFn("busy", [get(0), call(5)]);
  addFn("vector", [...pad(900), get(0)], true);
  m.exports.push({ name: "run", desc: { kind: "func", index: 0 } }, { name: "busy", desc: { kind: "func", index: 4 } });
  const bytes = emitBinary(m);
  const train = (e: WebAssembly.Exports) => {
    for (let i = 0; i < 5000; i++) (e.run as CallableFunction)(1);
    for (let i = 0; i < 20000; i++) (e.busy as CallableFunction)(1);
  };
  const p = recordBranchProfile(bytes, [train, train], undefined, true, true);
  expect(p.outlinedCalls?.map((edge) => edge[2])).toEqual([1, 2]);
  const large = inspectWasmCode(bytes, false).functions[0]!.refs.find((r) => r.kind === "func" && r.value === 3)!;
  const { binary } = applyWasmBranchProfile(bytes, {
    ...p,
    outlinedCalls: [[0, large.offset - 1, 3], ...p.outlinedCalls!],
  });
  const e = instance(binary);
  expect([e.run(1), e.run(0)]).toEqual([55, 0]);
  // Only the oversized callee and the extracted cold helper remain.
  const callsLeft = inspectWasmCode(binary, false).functions[0]!.refs.filter((r) => r.kind === "func");
  expect(callsLeft.map((r) => r.value)).toEqual([3, 6]);
  const hints = readBranchHints(new WebAssembly.Module(binary as BufferSource)).get(0);
  expect(hints?.map((h) => h.usually)).toEqual([0, 1, 1, 0]);
  expect(hints?.map((h) => h.offset)).toEqual(inspectWasmCode(withoutBranchHints(binary)).functions[0]!.offsets);
});

function sharedBranch() {
  const m = createEmptyModule();
  m.types.push({ kind: "func", params: [i32], results: [i32] });
  m.globals.push({ name: "count", type: i32, mutable: true, init: [n(0)] });
  m.functions.push(
    {
      name: "run",
      typeIdx: 0,
      exported: true,
      locals: [],
      body: [get(0), call(1), get(0), { op: "i32.eqz" }, call(1), add],
    },
    {
      name: "branch",
      typeIdx: 0,
      exported: false,
      locals: [{ name: "copy", type: i32 }],
      body: [
        get(0),
        { op: "local.tee", index: 1 },
        { op: "if", blockType: empty, then: [get(1), call(2), { op: "return" }] },
        n(4),
      ],
    },
    { name: "adapter", typeIdx: 0, exported: false, locals: [], body: [get(0), call(3), n(2), add] },
    {
      name: "increment",
      typeIdx: 0,
      exported: false,
      locals: [],
      body: [{ op: "global.get", index: 0 }, get(0), add, { op: "global.set", index: 0 }, get(0)],
    },
  );
  m.exports.push(
    { name: "run", desc: { kind: "func", index: 0 } },
    { name: "count", desc: { kind: "global", index: 0 } },
  );
  return emitBinary(m);
}

it("trains each nested call on its own caller path and still executes an untrained arm exactly once", () => {
  const bytes = sharedBranch();
  const hot = (e: WebAssembly.Exports) => {
    for (let i = 0; i < 80; i++) (e.run as CallableFunction)(0);
  };
  const p = recordBranchProfile(bytes, [hot, hot], undefined, false, true);
  const routes = p.hotPaths!;
  const sites = p.hotCalls!.filter(([j]) => j === 0);
  expect(sites).toHaveLength(2);
  expect(routes.filter(([j]) => j === 0).map((path) => [path[1], path.length])).toEqual([
    [sites[1]![1], 5],
    [sites[1]![1], 7],
  ]);
  const optimized = applyWasmBranchProfile(bytes, JSON.parse(JSON.stringify(p))).binary;
  expect(calls(optimized)).toBe(1);
  const e = instance(optimized);
  expect([e.run(0), e.run(8), e.run(0), e.count.value]).toEqual([7, 14, 7, 10]);
  expect(calls(applyWasmBranchProfile(bytes, { ...p, hotPaths: [] }).binary)).toBe(2);
  expect(calls(applyWasmBranchProfile(bytes, { ...p, hotPaths: undefined }).binary)).toBe(0);
  for (const path of [
    [0, 0, 1],
    [0, 0, 1, 1, -1],
    [0, 1, 2, 3, 4, 5],
  ]) {
    expect(() => applyWasmBranchProfile(bytes, { ...p, hotPaths: [path] })).toThrow(/invalid Wasm branch profile/);
  }
});

it("requires both training inputs to use a nested copy", () => {
  const bytes = sharedBranch();
  const work = (n: number) => (e: WebAssembly.Exports) => {
    for (let i = 0; i < 80; i++) (e.run as CallableFunction)(n);
  };
  const p = recordBranchProfile(bytes, [work(0), work(1)], undefined, false, true);
  expect(p.hotPaths?.some(([j]) => j === 0)).toBe(false);
  const { binary } = applyWasmBranchProfile(bytes, p);
  expect(calls(binary)).toBe(2);
  expect(instance(binary).run(9)).toBe(15);
});

it("ignores a stale nested call position or target without losing or replaying effects", () => {
  const bytes = sharedBranch();
  const hot = (e: WebAssembly.Exports) => {
    for (let i = 0; i < 80; i++) (e.run as CallableFunction)(0);
  };
  const p = recordBranchProfile(bytes, [hot, hot], undefined, false, true);
  const path = p.hotPaths!.find(([caller, ...rest]) => caller === 0 && rest.length === 4)!;
  const direct = applyWasmBranchProfile(bytes, { ...p, hotPaths: [] }).binary;
  expect(calls(direct)).toBe(2);
  for (const index of [3, 4]) {
    const stale = path.map((value, i) => (i === index ? value + 1 : value));
    const { binary } = applyWasmBranchProfile(bytes, { ...p, hotPaths: [stale] });
    expect(binary).toEqual(direct);
    const e = instance(binary);
    expect([e.run(0), e.run(8), e.run(0), e.count.value]).toEqual([7, 14, 7, 10]);
  }
});

it("charges the existing caller in the late pass and still fits a smaller subsequent call", () => {
  const m = createEmptyModule();
  m.types.push({ kind: "func", params: [i32], results: [i32] });
  const pad = (size: number) => Array.from({ length: size }, (): Instr => ({ op: "nop" }));
  m.functions.push(
    { name: "run", typeIdx: 0, exported: true, body: [...pad(7200), get(0), call(1), call(2)], locals: [] },
    { name: "large", typeIdx: 0, exported: false, body: [...pad(1200), get(0), n(3), add], locals: [] },
    { name: "small", typeIdx: 0, exported: false, body: [get(0), n(7), { op: "i32.mul" }], locals: [] },
  );
  m.exports.push({ name: "run", desc: { kind: "func", index: 0 } });
  const bytes = emitBinary(m);
  const code = inspectWasmCode(bytes, false);
  const sites = code.functions[0]!.refs.filter((r) => r.kind === "func").map(
    (r) => [0, r.offset - 1, r.value] as const,
  );
  // An impossible top edge must not veto an affordable copy when training.
  expect(
    hottestOutlinedCalls(code, [
      { edge: sites[0]!, hits: 10000 },
      { edge: sites[1]!, hits: 3000 },
    ]),
  ).toEqual([sites[1]]);
  const binary = inlineHotCalls(bytes, code, sites, { outlined: { directions: [], copied: new Map() } });
  const caller = inspectWasmCode(binary, false).functions[0]!;
  expect(caller.refs.filter((r) => r.kind === "func").map((r) => r.value)).toEqual([1]);
  expect(caller.body.length).toBeLessThanOrEqual(8192);
  expect(instance(binary).run(4)).toBe(49);
});

// The source bodies fit the late budget exactly. Moving the helper beyond
// slot 127 widens its local instructions, tipping the expanded copy over it.
function tightCopy(mixed: boolean, slack = 0) {
  const m = createEmptyModule();
  m.types.push({ kind: "func", params: [i32], results: [i32] });
  for (let i = 1; i <= 192; i++) m.types.push({ kind: "struct", name: "R" + i, fields: [] });
  const locals = Array.from({ length: 129 }, (_, i) => ({
    name: "s" + i,
    type: !mixed || i % 2 === 0 ? i32 : ({ kind: "ref_null", typeIdx: i % 4 === 1 ? 64 : 192 } as const),
  }));
  m.functions.push(
    {
      name: "run",
      typeIdx: 0,
      exported: true,
      locals,
      body: [n(7), set(129), get(0), call(1), get(129), add, get(0), add],
    },
    {
      name: "branch",
      typeIdx: 0,
      exported: false,
      locals: [{ name: "tmp", type: i32 }],
      body: [get(0), { op: "if", blockType: empty, then: [get(0), call(2), set(1)] }, get(1)],
    },
    {
      name: "inc",
      typeIdx: 0,
      exported: false,
      locals: [],
      body: [
        get(0),
        n(1),
        add,
        { op: "local.tee", index: 0 },
        { op: "if", blockType: empty, then: [get(0), { op: "return" }] },
        n(9),
      ],
    },
  );
  m.exports.push({ name: "run", desc: { kind: "func", index: 0 } });
  const size = inspectWasmCode(emitBinary(m), false).functions.reduce((sum, f) => sum + f.body.length, 0);
  m.functions[0]!.body.unshift(...Array.from({ length: 8192 - size - slack }, (): Instr => ({ op: "nop" })));
  return emitBinary(m);
}

function lateCopy(bytes: Uint8Array) {
  const code = inspectWasmCode(bytes, false);
  const sites = code.functions.flatMap(({ j, refs }) =>
    refs.filter((r) => r.kind === "func").map((r) => [j, r.offset - 1, r.value] as const),
  );
  const copied = new Map<number, Direction[]>();
  const collect = new Map<number, InlineProbe[]>();
  const binary = inlineHotCalls(bytes, code, sites, { outlined: { directions: [[], [1], [0]], copied }, collect });
  return { binary, copied, collect, sites };
}

it("extends a multi-byte local count across the caller and two nested copies", () => {
  const { binary } = lateCopy(tightCopy(false, 40));
  expect(calls(binary)).toBe(0);
  // 129 caller locals, a parameter and scratch, then another parameter.
  const body = inspectWasmCode(binary, false).functions[0]!.body;
  expect([...body.slice(0, 4)]).toEqual([1, 0x84, 1, 0x7f]);
  expect(instance(binary).run(4)).toBe(16);
});

it("regroups exact reference types and relocates nested hints, probes and local accesses on a tight late copy", () => {
  const { binary, copied, collect, sites } = lateCopy(tightCopy(true));
  const caller = inspectWasmCode(binary, false).functions[0]!;
  expect(calls(binary)).toBe(0);
  expect(caller.body.length).toBeLessThanOrEqual(8192);
  // Distinct heap types whose signed LEBs share their first byte.
  expect([...caller.body.slice(0, 11)]).toEqual([3, 68, 0x7f, 32, 0x63, 0xc0, 0, 32, 0x63, 0xc0, 1]);
  expect(copied.get(0)).toEqual([1, 0]);
  const [probe] = collect.get(0)!;
  expect(probe!.path).toEqual([...sites[0]!, ...sites[1]!.slice(1)]);
  expect(caller.body[probe!.offset]).toBe(2);
  const e = instance(binary);
  expect([e.run(1), e.run(0), e.run(-1)]).toEqual([10, 7, 15]);
});

it("keeps local names and rejects an over-budget copy without publishing its hints or probes", () => {
  const bytes = tightCopy(true);
  const named = new WasmEncoder();
  named.bytes(bytes.subarray(0, 8));
  for (const { id, payload } of inspectWasmCode(bytes, false).parts) {
    named.section(id, (e) => {
      e.bytes(payload);
      if (id === 0 && customName(payload) === "name") e.bytes([2, 6, 1, 0, 1, 3, 1, 120]); // name caller local 3 "x"
    });
  }
  for (const input of [named.finish(), tightCopy(false)]) {
    const { binary, copied, collect } = lateCopy(input);
    expect(calls(binary)).toBe(1);
    expect(copied.has(0)).toBe(false);
    expect(collect.has(0)).toBe(false);
    expect(instance(binary).run(3)).toBe(14);
  }
});

function tailFixture(mode: "tail" | "wrapper" | "handler") {
  const m = createEmptyModule();
  m.types.push({ kind: "func", params: [i32], results: [i32] });
  m.globals.push({ name: "count", type: i32, mutable: true, init: [n(0)] });
  const fn = (name: string, body: Instr[]) =>
    m.functions.push({ name, typeIdx: 0, exported: name === "run", locals: [], body });
  const transfer: Instr[] = [n(99), get(0), { op: "return_call", funcIdx: 1 }];
  if (mode === "handler") {
    m.types.push({ kind: "func", params: [], results: [] });
    m.tags.push({ name: "error", typeIdx: 1 });
    fn("run", [
      {
        op: "block",
        blockType: empty,
        body: [{ op: "try_table", blockType: empty, catches: [{ kind: "catch_all", depth: 0 }], body: transfer }],
      },
      n(42),
    ]);
    fn("fail", [{ op: "throw", tagIdx: 0 }]);
  } else {
    const choose: Instr[] = [get(0), { op: "if", blockType: empty, then: transfer }, n(7)];
    const cold: Instr[] = Array.from({ length: 80 }, (): Instr => ({ op: "nop" }));
    fn(
      "run",
      mode === "wrapper"
        ? [n(11), get(0), call(2), add]
        : [get(0), { op: "i32.eqz" }, { op: "if", blockType: empty, then: [...cold, n(0), set(0)] }, ...choose],
    );
    fn("target", [
      { op: "global.get", index: 0 },
      n(1),
      add,
      { op: "global.set", index: 0 },
      get(0),
      n(2),
      { op: "i32.eq" },
      { op: "if", blockType: empty, then: [n(35), { op: "return" }] },
      get(0),
      n(1),
      add,
    ]);
    if (mode === "wrapper") fn("choose", choose);
  }
  m.exports.push(
    { name: "run", desc: { kind: "func", index: 0 } },
    { name: "count", desc: { kind: "global", index: 0 } },
  );
  return emitBinary(m);
}

it("trains a residual direct tail site and returns the copied result exactly once", () => {
  const bytes = tailFixture("tail");
  const train = (e: WebAssembly.Exports) => {
    for (let i = 0; i < 5000; i++) (e.run as CallableFunction)(1);
  };
  const p = recordBranchProfile(bytes, [train, train], undefined, true, true);
  expect(p.hotCalls ?? []).toHaveLength(0);
  expect(p.outlinedCalls).toEqual([[0, expect.any(Number), 1]]);
  const { binary } = applyWasmBranchProfile(bytes, p);
  const root = inspectWasmCode(binary, false).functions[0]!;
  expect(root.refs.filter((r) => r.kind === "func").map((r) => r.value)).toEqual([2]);
  const e = instance(binary);
  expect([e.run(1), e.run(2), e.run(0), e.count.value]).toEqual([2, 35, 7, 2]);
  const hints = readBranchHints(new WebAssembly.Module(binary as BufferSource)).get(0);
  expect(hints?.map((h) => h.offset)).toEqual(inspectWasmCode(withoutBranchHints(binary)).functions[0]!.offsets);
});

it("resumes the ordinary caller of a copied tail wrapper with its stack prefix", () => {
  const bytes = tailFixture("wrapper");
  const train = (e: WebAssembly.Exports) => {
    for (let i = 0; i < 80; i++) run(e);
  };
  const { binary } = applyWasmBranchProfile(bytes, recordBranchProfile(bytes, [train, train], undefined, false, true));
  const root = inspectWasmCode(binary, false).functions[0]!;
  expect(root.refs.filter((r) => r.kind === "func").map((r) => r.value)).toEqual([1]);
  const e = instance(binary);
  expect([e.run(1), e.run(2), e.run(0), e.count.value]).toEqual([13, 46, 18, 2]);
});

it("keeps a throwing tail transfer outside the caller's handler even with forced feedback", () => {
  const bytes = tailFixture("handler");
  const code = inspectWasmCode(bytes, false);
  const off = code.functions[0]!.refs.find((r) => r.kind === "func")!.offset - 1;
  const edge = [0, off, 1] as const;
  expect(hottestOutlinedCalls(code, [{ edge, hits: 20000 }])).toEqual([]);
  const binary = inlineHotCalls(bytes, code, [edge], { outlined: { directions: [], copied: new Map() } });
  expect(binary).toBe(bytes);
  expect(() => instance(binary).run(3)).toThrow(WebAssembly.Exception);
});

it("does not let stale feedback outrank a genuine tail site or redirect the call", () => {
  const bytes = tailFixture("wrapper");
  const code = inspectWasmCode(bytes, false);
  const off = code.functions[2]!.refs.find((r) => r.kind === "func")!.offset - 1;
  const edge = [2, off, 1] as const;
  const stale = [2, off, 0] as const;
  const sites = [
    { edge: stale, hits: 20000 },
    { edge, hits: 5000 },
  ];
  const apply = (edges: (typeof edge | typeof stale)[]) =>
    inlineHotCalls(bytes, code, edges, { outlined: { directions: [], copied: new Map() } });
  expect(apply([stale])).toBe(bytes);
  const fresh = apply([edge]);
  expect(fresh).not.toBe(bytes);
  for (const order of [sites, [...sites].reverse()]) {
    expect(hottestOutlinedCalls(code, order)).toEqual([edge]);
    expect(apply(order.map((s) => s.edge))).toEqual(fresh);
  }
});

it("excludes a tail site that would exceed the local budget before ranking other sites", () => {
  const m = createEmptyModule();
  m.types.push({ kind: "func", params: [i32], results: [i32] });
  const locals = (n: number) => Array.from({ length: n }, (_, i) => ({ name: "slot" + i, type: i32 }));
  for (const n of [1998, 0]) {
    m.functions.push({
      name: "caller" + n,
      typeIdx: 0,
      exported: false,
      locals: locals(n),
      body: [get(0), { op: "return_call", funcIdx: 2 }],
    });
  }
  m.functions.push({ name: "target", typeIdx: 0, exported: false, locals: locals(1), body: [get(0)] });
  const code = inspectWasmCode(emitBinary(m), false);
  const edge = (j: number) => [j, code.functions[j]!.refs.find((r) => r.kind === "func")!.offset - 1, 2] as const;
  expect(
    hottestOutlinedCalls(code, [
      { edge: edge(0), hits: 20000 },
      { edge: edge(1), hits: 5000 },
    ]),
  ).toEqual([edge(1)]);
});
