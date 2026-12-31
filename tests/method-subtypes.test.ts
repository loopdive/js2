// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { guardedEntrySites, guardSourceEntries } from "../src/backend/wasmgc/program/guarded-prototype-methods.js";
import { projectMethodSubtypes } from "../src/backend/wasmgc/program/method-subtypes.js";
import { canonicalTypes } from "../src/backend/wasmgc/program/canonical-gc-types.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import type { InvocationContextSlots } from "../src/wasm/model/module-records.js";
import { i32Const as n, localGet as get, localTee as tee } from "../src/runtime/wasmgc/values/emit-idioms.js";
import { COMPARABLE_OBJECT, type NeutralInstr, SMALL_INTEGER } from "../src/wasm/model/neutral-instructions.js";
import { emitGc, neutralModule, onColumns } from "./helpers/neutral-programs.js";

const tagOf = (op: NeutralInstr) => (op.op === "record.new" ? op.methodTag : undefined);

function fixture(alias = false, shared = false) {
  const mod = neutralModule();
  const i32 = { kind: "i32" } as const,
    any = { kind: "anyref" } as const;
  mod.types.push(
    {
      kind: "struct",
      name: "closure",
      superTypeIdx: -1,
      final: false,
      fields: [{ name: "capture", type: i32, mutable: false }],
    },
    { kind: "func", params: [{ kind: "ref_null", typeIdx: 0 }], results: [any] },
    { kind: "func", params: [any, any], results: [any] },
    { kind: "func", params: [i32, i32, i32], results: [i32] },
  );
  if (alias) mod.types.push({ ...mod.types[0]! });
  const base = (target: number) => (alias && target === 1 ? 4 : 0);
  for (const value of [10, 20])
    mod.functions.push({
      name: "add" + value,
      typeIdx: 1,
      exported: false,
      locals: [],
      body: [get(0), { op: "record.get", type: 0, field: 0 }, n(value), { op: "i32.add" }, { op: "integer.box" }],
    });
  mod.functions.push({
    name: "fallback",
    typeIdx: 2,
    exported: false,
    locals: [],
    body: [n(99), { op: "integer.box" }],
  });
  const allocate = (target: number): NeutralInstr[] => [
    get(2),
    { op: "record.new", type: base(target), sourceClosure: { target, method: "m" + target } },
  ];
  const call = (index: number): NeutralInstr[] => [
    { op: "object.null", type: COMPARABLE_OBJECT },
    get(3),
    shared && index === 1
      ? { op: "call", funcIdx: 4, prototypeMethod: "m0", sharedMethodArity: 0 }
      : { op: "call", funcIdx: 2, prototypeMethod: "m" + index },
  ];
  mod.functions.push({
    name: "probe",
    typeIdx: 3,
    exported: true,
    locals: [{ name: "method", type: any }],
    body: [
      get(0),
      { op: "if", blockType: { kind: "val", type: any }, then: allocate(1), else: allocate(0) },
      { op: "local.set", index: 3 },
      get(1),
      { op: "if", blockType: { kind: "val", type: any }, then: call(1), else: call(0) },
      { op: "object.as", type: SMALL_INTEGER },
      { op: "integer.unbox" },
    ],
  });
  mod.exports.push({ name: "probe", desc: { kind: "func", index: 3 } });
  if (shared) mod.functions.push({ ...mod.functions[2]!, name: "shared", body: [n(88), { op: "integer.box" }] });
  const invocationContext: InvocationContextSlots = { globals: [0, 0, 0], constructRecord: [], adapters: [] };
  const sites = guardedEntrySites({
    undefinedGlobal: 0,
    dispatchers: [{ handle: 2, arity: 0 }],
    targets: [0, 1].map((handle) => ({ handle, allocation: base(handle), self: 0, arity: 0 })),
  });
  walkInstructionDag(mod.functions[3]!.body, sites.inspect);
  return guardSourceEntries(
    { ...mod, invocationContext },
    sites,
    mod.functions.map(() => 0),
  );
}

it("keeps the right fallback for two zero-argument calls of the same source method", () => {
  const mod = fixture(false, true);
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitGc(mod))));
  const probe = exports.probe as (closure: number, site: number, capture: number) => number;
  expect([probe(0, 0, 3), probe(0, 1, 3)]).toEqual([13, 13]);
  expect([probe(1, 0, 3), probe(1, 1, 3)]).toEqual([99, 88]);
});

function verify(binary: Uint8Array) {
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(binary)));
  const probe = exports.probe as (closure: number, site: number, capture: number) => number;
  expect([probe(0, 0, 3), probe(1, 1, 7), probe(1, 0, 3), probe(0, 1, 7), probe(1, 1, 9)]).toEqual([
    13, 27, 99, 99, 29,
  ]);
}

it("distinguishes same-layout methods and preserves captures and replacement misses", () => {
  const input = fixture();
  verify(emitGc(input));
  const mod = onColumns(projectMethodSubtypes, input);
  const rec = mod.types.at(-1);
  if (rec?.kind !== "rec") throw Error("missing private method group");
  expect(rec.types).toHaveLength(2);
  const ids = canonicalTypes(mod.types, new Map(), { id: 0 });
  expect(ids.at(-1)).not.toBe(ids.at(-2));
  for (const wrapper of mod.functions.slice(4)) {
    const ops: string[] = [];
    walkInstructionDag(wrapper.body, (op) => ops.push(op.op));
    expect(ops).toContain("object.is");
    expect(ops).not.toContain("record.get");
  }
  verify(emitGc(mod));
});

function withGuardedTee(mismatch?: "index" | "exit") {
  const input = fixture();
  for (const wrapper of input.functions.slice(4)) {
    const block = wrapper.body[0];
    if (block?.op !== "block") throw Error("missing original method guard");
    wrapper.locals.push({ name: "savedMethod", type: { kind: "anyref" } });
    block.body[4] = get(mismatch === "index" ? 1 : 2);
    // The target call also consumes the saved value, so dropping the tee
    // would leave its receiver null even when the subtype check succeeds.
    block.body[10] = get(2);
    if (mismatch === "exit") block.body[9] = { op: "br_if", depth: 1 };
    block.body.splice(1, 0, tee(2));
    if (mismatch === "exit") block.body = [{ op: "block", blockType: { kind: "empty" }, body: block.body }];
  }
  return input;
}

it("projects tee-fed guards and preserves their saved objects for the method call", () => {
  const input = withGuardedTee();
  verify(emitGc(input));
  const result = onColumns(projectMethodSubtypes, input);
  const rec = result.types.at(-1);
  if (rec?.kind !== "rec") throw Error("missing private method group");
  expect(rec.types).toHaveLength(2);
  for (const wrapper of result.functions.slice(4)) {
    const block = wrapper.body[0];
    if (block?.op !== "block") throw Error("missing projected guard");
    expect(block.body.slice(0, 3)).toEqual([get(1), tee(2), expect.objectContaining({ op: "object.is" })]);
    expect(block.body.some((op) => op.op === "record.get")).toBe(false);
  }
  verify(emitGc(result));
});

it.each(["index", "exit"] as const)("retains tee-fed tag guards when the reload or miss %s differs", (mismatch) => {
  const input = withGuardedTee(mismatch);
  verify(emitGc(input));
  const result = onColumns(projectMethodSubtypes, input);
  expect(result.types).toHaveLength(input.types.length);
  for (const wrapper of result.functions.slice(4)) {
    let reads = 0;
    walkInstructionDag(wrapper.body, (op) => {
      if (op.op === "record.get") reads++;
    });
    expect(reads).toBe(1);
  }
  verify(emitGc(result));
});

it("retains tag guards if even one producer does not say its tag", () => {
  const input = fixture();
  const branch = input.functions[3]!.body[1];
  if (branch?.op !== "if") throw Error("missing allocation");
  const allocation = branch.then.at(-1)!;
  expect(tagOf(allocation)).toBeDefined();
  branch.then[branch.then.length - 1] = { ...allocation, methodTag: undefined } as NeutralInstr;
  const mod = onColumns(projectMethodSubtypes, input);
  expect(mod.types).toHaveLength(input.types.length);
  verify(emitGc(mod));
});

it("does not take the tag of an allocation that has another type since", () => {
  const input = fixture();
  const branch = input.functions[3]!.body[1];
  if (branch?.op !== "if") throw Error("missing allocation");
  const [allocation, tag] = [branch.then.at(-1)!, tagOf(branch.then.at(-1)!)!];
  const other = input.types.push({ kind: "struct", name: "other", fields: [] }) - 1;
  input.functions[0]!.body.unshift({ ...allocation, type: other } as NeutralInstr, { op: "drop" });
  const made = onColumns(projectMethodSubtypes, input);
  expect(made.functions[0]!.body[0]).toMatchObject({ op: "record.new", type: other });
  expect(tag.type).not.toBe(other);
  verify(emitGc(made));
});

it("keeps all equivalent parents interchangeable for both allocations and guards", () => {
  const input = fixture(true);
  const allocations = input.functions[3]!.body[1];
  if (allocations?.op !== "if") throw Error("missing allocation");
  const a = tagOf(allocations.then.at(-1)!)!.type;
  const b = tagOf(allocations.else!.at(-1)!)!.type;
  expect(a).not.toBe(b);
  // Both guards may legally name just one of the two equivalent parents.
  for (const wrapper of input.functions.slice(4))
    walkInstructionDag(wrapper.body, (op) => {
      if ((op.op === "object.is" || op.op === "object.as" || op.op === "record.get") && op.type === a) op.type = b;
    });
  verify(emitGc(input));
  const result = onColumns(projectMethodSubtypes, input);
  const ids = canonicalTypes(result.types, new Map(), { id: 0 });
  expect(ids[a]).toBe(ids[b]);
  const group = result.types.at(-1);
  if (group?.kind !== "rec") throw Error("missing method group for aliases");
  expect(group.types).toHaveLength(2);
  verify(emitGc(result));
  // An unauthenticated producer on the unused spelling blocks both.
  allocations.then[allocations.then.length - 1] = { ...allocations.then.at(-1)!, methodTag: undefined } as NeutralInstr;
  expect(onColumns(projectMethodSubtypes, input).types).toHaveLength(input.types.length);
});

it("declines a projection that would merge a final carrier with an existing nonfinal struct", () => {
  const input = fixture();
  const carrier = input.types.at(-1);
  if (carrier?.kind !== "sub") throw Error("missing method carrier");
  input.types.push({ ...carrier, final: false });
  const result = onColumns(projectMethodSubtypes, input);
  expect(result.types).toHaveLength(input.types.length);
  verify(emitGc(result));
});

function environmentFixture() {
  const input = fixture(true);
  input.functions[1]!.body = [n(20), { op: "integer.box" }];
  const wrapper = input.functions.find((f) => f.name.startsWith("__guarded_method_1_"))!;
  const block = wrapper.body[0];
  if (block?.op !== "block") throw Error("missing original method guard");
  return { input, ops: block.body };
}

function projectProbe(input: ReturnType<typeof fixture>) {
  const result = onColumns(projectMethodSubtypes, input);
  const hits = result.functions.slice(4).map((fn) => {
    const block = fn.body[0];
    if (block?.op !== "block") throw Error("missing projected guard");
    expect(block.body.some((op) => op.op === "record.get")).toBe(false);
    return block.body.slice(4);
  });
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitGc(result))));
  const probe = exports.probe as (closure: number, site: number, capture: number) => number;
  return { hits, probe };
}

it("drops only an unread environment, including through an equivalent parent type", () => {
  const { input } = environmentFixture();
  const { hits, probe } = projectProbe(input);
  expect(hits.flat().filter((op) => op.op === "object.null")).toEqual([{ op: "object.null", type: 0 }]);
  expect([probe(1, 1, 7), probe(0, 0, 9), probe(1, 0, 4), probe(0, 1, 3)]).toEqual([20, 19, 99, 99]);
});

it("retains a capture used only in a nested block", () => {
  const { input } = environmentFixture();
  input.functions[1]!.body = [
    {
      op: "block",
      blockType: { kind: "val", type: { kind: "anyref" } },
      body: [get(0), { op: "record.get", type: 0, field: 0 }, { op: "integer.box" }],
    },
  ];
  expect(projectProbe(input).probe(1, 1, 41)).toBe(41);
});

it("keeps a trapping cast when a different local supplies the environment", () => {
  const { input, ops } = environmentFixture();
  ops[10] = get(0);
  const { probe } = projectProbe(input);
  expect(() => probe(1, 1, 5)).toThrow(WebAssembly.RuntimeError);
  expect(probe(0, 1, 5)).toBe(99);
});

it("keeps a trapping cast to an unrelated environment even on the checked local", () => {
  const { input, ops } = environmentFixture();
  const typeIdx = input.types.length;
  input.types.push({ kind: "struct", name: "unrelated", fields: [] });
  input.functions[1]!.typeIdx = input.types.length;
  input.types.push({ kind: "func", params: [{ kind: "ref_null", typeIdx }], results: [{ kind: "anyref" }] });
  ops[11] = { op: "object.as", type: typeIdx };
  const { probe } = projectProbe(input);
  expect(() => probe(1, 1, 7)).toThrow(WebAssembly.RuntimeError);
  expect(probe(0, 1, 5)).toBe(99);
});

it("retains the cast for a non-nullable environment parameter", () => {
  const { input } = environmentFixture();
  input.functions[1]!.typeIdx = input.types.length;
  input.types.push({ kind: "func", params: [{ kind: "ref", typeIdx: 0 }], results: [{ kind: "anyref" }] });
  const { hits, probe } = projectProbe(input);
  expect(hits.flat().filter((op) => op.op === "object.as")).toHaveLength(2);
  expect(probe(1, 1, 2)).toBe(20);
});

it("keeps the original stack value when a later argument supplies the environment", () => {
  const { input, ops } = environmentFixture();
  const index = input.globals.length;
  input.globals.push({
    name: "environment",
    type: { kind: "ref_null", typeIdx: 0 },
    mutable: false,
    init: [{ op: "object.null", type: 0 }],
  });
  ops.splice(12, 0, { op: "global.get", index });
  const { hits, probe } = projectProbe(input);
  expect(hits.flat().filter((op) => op.op === "object.as")).toHaveLength(2);
  expect(probe(1, 1, 2)).toBe(20);
});
