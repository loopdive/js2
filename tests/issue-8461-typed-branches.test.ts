// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { WasmEncoder } from "../src/emit/encoder.js";
import { emitBinary } from "../src/emit/binary.js";
import { createEmptyModule, type Instr } from "../src/ir/types.js";
import { applyWasmBranchProfile, inspectWasmCode } from "../src/emit/branch-hints.js";
import { specializeTypedBranches, typedBranchSites } from "../src/emit/typed-branches.js";
import { recordBranchProfile } from "./dogfood/wasmgc-cold-if.js";

const i32 = { kind: "i32" } as const;
const empty = { kind: "empty" } as const;
const get = (index: number): Instr => ({ op: "local.get", index });
const n = (value: number): Instr => ({ op: "i32.const", value });
const base = 0,
  leaf = 1,
  sibling = 2,
  unrelated = 3,
  open = 4;
const names = ["base", "leaf", "sibling", "unrelated", "open"] as const;

function fixture(
  mode: "guard" | "cast" | "boolean" | "replace" | "split" | "carry" = "guard",
  { repeat = 1, wrap = false } = {},
) {
  const m = createEmptyModule();
  const field = { name: "value", type: i32, mutable: true };
  const receiver = { kind: mode === "boolean" ? "anyref" : "eqref" } as const;
  m.types.push(
    { kind: "struct", name: "Base", fields: [field], superTypeIdx: -1 },
    { kind: "struct", name: "Leaf", fields: [field], superTypeIdx: base, final: true },
    { kind: "struct", name: "Sibling", fields: [field, { ...field, name: "extra" }], superTypeIdx: base, final: true },
    { kind: "struct", name: "Unrelated", fields: [field] },
    { kind: "struct", name: "Open", fields: [field], superTypeIdx: base },
    { kind: "func", params: [receiver], results: [i32] },
    { kind: "func", params: [], results: [receiver] },
    { kind: "func", params: [receiver, i32], results: [] },
  );
  m.globals.push({ name: "guard", type: i32, mutable: true, init: [n(7)] });
  m.exports.push({ name: "guard", desc: { kind: "global", index: 0 } });
  const tee = mode === "guard" || mode === "boolean";
  const test: Instr[] = [get(0)];
  if (tee) test.push({ op: "local.tee", index: 1 });
  test.push({ op: "ref.test", typeIdx: base });
  // Make the tee observable even on the failure edge.
  const check: Instr[] = tee ? [get(1), { op: "ref.is_null" }, { op: "i32.sub" }] : [];
  const checked: Instr[] = [...test, { op: "i32.eqz" }, { op: "br_if", depth: 1 }];
  if (mode === "guard" || mode === "split")
    checked.push(
      { op: "global.get", index: 0 },
      n(7),
      { op: "i32.ne" },
      { op: "br_if", depth: mode === "split" ? 0 : 1 },
    );
  if (mode === "replace") checked.push(n(91), { op: "struct.new", typeIdx: base }, { op: "local.set", index: 0 });
  checked.push(
    get(tee ? 1 : 0),
    { op: "ref.cast", typeIdx: base },
    { op: "struct.get", typeIdx: base, fieldIdx: 0 },
    ...check,
    { op: "return" },
  );
  m.functions.push({
    name: wrap ? "inner" : "run",
    exported: true,
    typeIdx: 5,
    locals: [{ name: "saved", type: receiver }],
    body:
      mode === "boolean"
        ? [...test, ...check]
        : [
            {
              op: "block",
              blockType: empty,
              body: [
                { op: "block", blockType: empty, body: checked },
                n(-4),
                { op: "return" }, // Only the split guard exits here.
              ],
            },
            n(-7),
            ...check,
          ],
  });
  if (mode === "carry") {
    m.functions[0]!.body = [
      n(-7),
      ...test,
      { op: "i32.eqz" },
      { op: "br_if", depth: 0 },
      get(0),
      { op: "ref.cast", typeIdx: base },
      { op: "struct.get", typeIdx: base, fieldIdx: 0 },
      { op: "return" },
    ];
  }
  if (repeat > 1) {
    const body = m.functions[0]!.body;
    const copies = Array.from({ length: repeat - 1 }, () => [...test, { op: "drop" } as Instr]);
    body.unshift(...copies.flat());
  }
  for (const [typeIdx, name] of names.entries()) {
    const body = [n(10 + typeIdx)];
    if (typeIdx === sibling) body.push(n(99));
    body.push({ op: "struct.new", typeIdx });
    m.functions.push({ name, exported: true, typeIdx: 6, locals: [], body });
  }
  m.functions.push({
    name: "write",
    exported: true,
    typeIdx: 7,
    locals: [],
    body: [get(0), { op: "ref.cast", typeIdx: base }, get(1), { op: "struct.set", typeIdx: base, fieldIdx: 0 }],
  });
  if (wrap)
    m.functions.push({
      name: "run",
      exported: true,
      typeIdx: 5,
      locals: [],
      body: [get(0), { op: "call", funcIdx: 0 }],
    });
  m.functions.forEach(({ name }, index) => m.exports.push({ name, desc: { kind: "func", index } }));
  return emitBinary(m);
}

type API = Record<(typeof names)[number], () => unknown> & {
  run(value: unknown): number;
  write(value: unknown, n: number): void;
  guard: WebAssembly.Global;
};
function instance(bytes: Uint8Array) {
  return new WebAssembly.Instance(new WebAssembly.Module(bytes as BufferSource)).exports as API;
}
function workload(count = 100, kind: (typeof names)[number] = "leaf", misses = 0) {
  return (exports: WebAssembly.Exports) => {
    const e = exports as API;
    const value = e[kind]();
    for (let i = 0; i < count; i++) e.run(value);
    for (let i = 0; i < misses; i++) e.run(e.sibling());
  };
}
const run = workload();
function train(bytes: Uint8Array, second = run) {
  return recordBranchProfile(bytes, [run, second], undefined, false, false, true);
}

it.each(["cast", "guard"] as const)("carries the checked value across a nested %s and preserves both exits", (mode) => {
  const bytes = fixture(mode);
  const p = train(bytes);
  expect(p.typedBranches).toHaveLength(1);
  const { binary } = applyWasmBranchProfile(bytes, JSON.parse(JSON.stringify(p)));
  const rewritten = specializeTypedBranches(bytes, inspectWasmCode(bytes), p.typedBranches!);
  const ops = inspectWasmCode(rewritten).functions[0]!.opcodes;
  expect(ops).toContain(256 * (1 + 24) + 0xfb); // br_on_cast
  expect(ops).not.toContain(256 * (1 + 22) + 0xfb); // ref.cast
  expect(inspectWasmCode(binary, false).functions[0]!.body).toEqual(inspectWasmCode(rewritten).functions[0]!.body);
  for (const code of [bytes, binary]) {
    const e = instance(code);
    expect(names.map((name) => e.run(e[name]()))).toEqual([10, 11, 12, -7, 14]);
    expect(e.run(null)).toBe(mode === "guard" ? -8 : -7);
    const v = e.leaf();
    e.write(v, 73);
    expect(e.run(v)).toBe(73);
    e.guard.value = 6;
    expect([e.run(v), e.run(e.base())]).toEqual(mode === "guard" ? [-7, -7] : [73, 10]);
    e.guard.value = 7;
    expect(e.run(v)).toBe(73);
  }
});

it("preserves the independent boolean result, tee and nullable anyref fallback", () => {
  const bytes = fixture("boolean");
  const p = train(bytes);
  expect(p.typedBranches).toHaveLength(1);
  const { binary } = applyWasmBranchProfile(bytes, p);
  expect(inspectWasmCode(binary, false).functions[0]!.body).not.toEqual(
    inspectWasmCode(bytes, false).functions[0]!.body,
  );
  for (const code of [bytes, binary]) {
    const e = instance(code);
    expect(names.map((name) => e.run(e[name]()))).toEqual([1, 1, 1, 0, 1]);
    expect([e.run(null), e.run(42), e.run({})]).toEqual([-1, 0, 0]);
  }
});

it("retains both tests when the branch carries a function result below the condition", () => {
  const bytes = fixture("carry", { repeat: 2 });
  const profile = train(bytes);
  expect(profile.typedBranches).toHaveLength(2);
  const { binary } = applyWasmBranchProfile(bytes, profile);
  const code = inspectWasmCode(binary, false);
  expect(code.functions[0]!.refs.filter((r) => r.kind === "type" && r.value === leaf)).toHaveLength(2);
  const e = instance(binary);
  expect([e.run(e.leaf()), e.run(e.sibling()), e.run(null)]).toEqual([11, 12, -7]);
});

it("uses the current local if a write intervenes between test and cast", () => {
  const bytes = fixture("replace");
  const profile = train(bytes);
  expect(profile.typedBranches).toHaveLength(1);
  const { binary } = applyWasmBranchProfile(bytes, profile);
  for (const code of [bytes, binary]) {
    const e = instance(code);
    expect([e.run(e.leaf()), e.run(e.sibling()), e.run(null)]).toEqual([91, 91, -7]);
  }
});

it("keeps the original order when the global guard and the type test have different exits", () => {
  const bytes = fixture("split");
  const p = train(bytes);
  expect(p.typedBranches).toHaveLength(1);
  const { binary } = applyWasmBranchProfile(bytes, p);
  for (const code of [bytes, binary]) {
    const e = instance(code);
    e.guard.value = 6;
    expect([e.run(e.leaf()), e.run(e.base()), e.run(e.unrelated()), e.run(null)]).toEqual([-4, -4, -7, -7]);
  }
});

it("trains and replays the site copied into the caller by hot inlining", () => {
  const bytes = fixture("guard", { wrap: true });
  const caller = inspectWasmCode(bytes).functions.find((f) => f.name === "run")!;
  const p = recordBranchProfile(bytes, [run, run], undefined, true, true, true);
  expect(p.hotCalls).toHaveLength(1);
  expect(p.typedBranches?.map(([j]) => j)).toEqual([caller.j]);
  const { binary } = applyWasmBranchProfile(bytes, p);
  const body = inspectWasmCode(binary, false).functions[caller.j]!;
  expect(body.refs.some((r) => r.kind === "func" && r.value === 0)).toBe(false);
  expect(body.refs.some((r) => r.kind === "type" && r.value === leaf)).toBe(true);
  const e = instance(binary);
  expect([e.run(e.leaf()), e.run(e.sibling()), e.run(null)]).toEqual([11, 12, -8]);
  e.guard.value = 8;
  expect(e.run(e.leaf())).toBe(-7);
});

it("requires a frequent final descendant agreed on independently by both inputs", () => {
  const bytes = fixture("boolean");
  expect(train(bytes, workload(50)).typedBranches).toHaveLength(1);
  expect(train(bytes, workload(98, "leaf", 2)).typedBranches).toHaveLength(1);
  for (const second of [workload(49), workload(97, "leaf", 3), workload(100, "sibling")]) {
    expect(train(bytes, second).typedBranches).toBeUndefined();
    expect(recordBranchProfile(bytes, [second, run], undefined, false, false, true).typedBranches).toBeUndefined();
  }
  for (const same of [workload(100, "base"), workload(100, "open"), workload(100, "unrelated")])
    expect(recordBranchProfile(bytes, [same, same], undefined, false, false, true).typedBranches).toBeUndefined();
  const disabled = recordBranchProfile(bytes, [run, run]);
  expect(disabled.typedBranches).toBeUndefined();
  expect(applyWasmBranchProfile(bytes, disabled).binary).toEqual(bytes);
});

it("revalidates offsets and the actual type hierarchy and refuses unknown code metadata", () => {
  const bytes = fixture();
  const p = train(bytes);
  const [j, off, tested, target] = p.typedBranches![0]!;
  expect([j, tested, target]).toEqual([0, base, leaf]);
  const code = inspectWasmCode(bytes);
  for (const site of [
    [j + 100, off, base, leaf],
    [j, off + 1, base, leaf],
    [j, off, sibling, leaf],
    [j, off, base, base],
    [j, off, base, unrelated],
    [j, off, base, open],
    [j, off, base, 5],
    [j, off, base, 999],
  ] as const)
    expect(specializeTypedBranches(bytes, code, [site])).toEqual(bytes);
  const out = new WasmEncoder();
  out.bytes(bytes.subarray(0, 8));
  for (const { id, payload } of code.parts)
    out.section(id, (section) => {
      section.bytes(payload);
      // Name label 0 in function 0 "L". A new block would steal that label.
      if (id === 0) section.bytes([3, 6, 1, 0, 1, 0, 1, 76]);
    });
  const named = out.finish();
  expect(specializeTypedBranches(named, inspectWasmCode(named), p.typedBranches!)).toBe(named);
  const tagged = Uint8Array.from([...bytes, 0, 2, 1, 120]); // unknown custom section "x"
  expect(specializeTypedBranches(tagged, inspectWasmCode(tagged), p.typedBranches!)).toEqual(tagged);
  expect(() => applyWasmBranchProfile(bytes, { ...p, typedBranches: [[j, -1, base, leaf]] })).toThrow(
    /invalid Wasm branch profile/,
  );
});

it("bounds code growth across many adjacent preferences in a single caller", () => {
  const bytes = fixture("boolean", { repeat: 700 });
  const code = inspectWasmCode(bytes);
  const sites = typedBranchSites(code).map(({ j, off, base }) => [j, off, base, leaf] as const);
  expect(sites).toHaveLength(700);
  const binary = specializeTypedBranches(bytes, code, sites);
  const applied = inspectWasmCode(binary).functions[0]!.offsets.length;
  expect(applied).toBeGreaterThan(0);
  expect(applied).toBeLessThan(sites.length);
  const e = instance(binary);
  expect([e.run(e.leaf()), e.run(e.base()), e.run(null)]).toEqual([1, 1, -1]);
});
