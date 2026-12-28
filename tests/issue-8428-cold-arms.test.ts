// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { recordBranchProfile } from "./dogfood/wasmgc-cold-if.js";
import { expect, it } from "vitest";
import { emitBinary } from "../src/emit/binary.js";
import { createEmptyModule, type Instr, type ValType } from "../src/ir/types.js";
import { applyWasmBranchProfile, inspectWasmCode, type WasmBranchProfile } from "../src/emit/branch-hints.js";

const i32 = { kind: "i32" } as const;
const empty = { kind: "empty" } as const;
const result = { kind: "val", type: i32 } as const;
const literal = (value: number): Instr => ({ op: "i32.const", value });
const get = (index: number): Instr => ({ op: "local.get", index });
const set = (index: number): Instr => ({ op: "local.set", index });
const pad = Array.from({ length: 48 }, (): Instr => ({ op: "nop" }));

function fixture(body: Instr[], locals: ValType[] = []) {
  const mod = createEmptyModule();
  mod.types.push({ kind: "func", params: [i32, i32], results: [i32] });
  mod.types.push({ kind: "struct", name: "Cell", fields: [{ name: "value", type: i32, mutable: true }] });
  mod.globals.push({ name: "count", type: i32, mutable: true, init: [literal(0)] });
  mod.functions.push({
    name: "run",
    typeIdx: 0,
    locals: locals.map((type, i) => ({ name: `temp${i}`, type })),
    exported: true,
    body,
  });
  mod.exports.push(
    { name: "run", desc: { kind: "func", index: 0 } },
    { name: "count", desc: { kind: "global", index: 0 } },
  );
  return emitBinary(mod);
}

function apply(bytes: Uint8Array, coldArms?: number[], training = bytes) {
  const { name, opcodes, offsets } = inspectWasmCode(training).functions[0]!;
  const directions = offsets.map((_, i) => (coldArms?.[i] === 1 ? 0 : coldArms?.[i] === 3 ? null : 1));
  const profile: WasmBranchProfile = {
    schema: "wasmgc-branch-hints-v1",
    functions: [{ name, opcodes, directions, coldArms }],
  };
  const { binary, hints } = applyWasmBranchProfile(bytes, profile);
  const { functions } = inspectWasmCode(binary, false);
  const helpers = functions.filter((f) => f.name.startsWith("__cold_continuation_"));
  const wasm = new WebAssembly.Module(binary as BufferSource);
  const { run, count } = new WebAssembly.Instance(wasm).exports as {
    run: (flag: number, value: number) => number;
    count: WebAssembly.Global;
  };
  return { run, count, helpers, hints, caller: functions[0]!, wasm };
}

it("restores conditional and unconditional writes above a stack result and performs the effect once", () => {
  const cold: Instr[] = [
    ...pad,
    { op: "global.get", index: 0 },
    literal(1),
    { op: "i32.add" },
    { op: "global.set", index: 0 },
    get(1),
    { op: "if", blockType: empty, then: [literal(6), set(2)] },
    literal(3),
    set(1),
    literal(5),
  ];
  const bytes = fixture(
    [
      literal(8),
      set(2),
      get(0),
      { op: "if", blockType: result, then: [literal(7)], else: cold },
      literal(100),
      { op: "i32.mul" },
      get(1),
      literal(10),
      { op: "i32.mul" },
      { op: "i32.add" },
      get(2),
      { op: "i32.add" },
    ],
    [i32],
  );
  const { run, count, helpers } = apply(bytes, [2, 0]);
  expect(run(1, 4)).toBe(748);
  expect(count.value).toBe(0);
  expect([run(0, 4), run(0, 0)]).toEqual([536, 538]);
  expect(count.value).toBe(2);
  expect(helpers).toHaveLength(1);
});

it("returns a write whose only use is across the loop backedge", () => {
  const bytes = fixture(
    [
      {
        op: "loop",
        blockType: empty,
        body: [
          get(1),
          set(2),
          get(0),
          { op: "if", blockType: empty, then: [...pad, get(2), literal(7), { op: "i32.add" }, set(1)] },
          get(0),
          literal(1),
          { op: "i32.sub" },
          { op: "local.tee", index: 0 },
          { op: "br_if", depth: 0 },
        ],
      },
      get(2),
    ],
    [i32],
  );
  const { run, helpers, caller, wasm } = apply(bytes, [1, 0]);
  expect([run(1, 3), run(4, 3)]).toEqual([3, 24]);
  // Both offsets fit in one byte. The br_if moves when the preceding arm shrinks.
  const [section] = WebAssembly.Module.customSections(wasm, "metadata.code.branch_hint");
  const backedge = caller.body.lastIndexOf(0x0d);
  expect(backedge).toBeLessThan(inspectWasmCode(bytes).functions[0]!.offsets[1]!);
  expect([...new Uint8Array(section!)]).toEqual([1, 0, 2, caller.offsets[0], 1, 0, backedge, 1, 1]);
  expect(helpers).toHaveLength(1);
});

it("keeps typed references aliased across a cold store", () => {
  const cell = { kind: "ref_null", typeIdx: 1 } as const;
  const bytes = fixture(
    [
      get(1),
      { op: "struct.new", typeIdx: 1 },
      { op: "local.tee", index: 2 },
      set(3),
      get(0),
      {
        op: "if",
        blockType: empty,
        then: [...pad, get(2), literal(42), { op: "struct.set", typeIdx: 1, fieldIdx: 0 }],
      },
      get(3),
      { op: "struct.get", typeIdx: 1, fieldIdx: 0 },
    ],
    [cell, cell],
  );
  const { run, helpers } = apply(bytes, [1]);
  expect([run(0, 9), run(1, 9)]).toEqual([9, 42]);
  expect(helpers).toHaveLength(1);
});

it("shares both identical cold arms even without a direction hint", () => {
  const arm: Instr[] = [...pad, get(1), get(0), { op: "i32.sub" }];
  const bytes = fixture([get(0), { op: "if", blockType: result, then: arm, else: arm }]);
  const { run, helpers, caller, hints } = apply(bytes, [3]);
  expect(hints).toBe(0);
  expect([run(0, 9), run(2, 9)]).toEqual([9, 7]);
  expect(helpers).toHaveLength(1);
  expect(caller.refs.filter((r) => r.kind === "func").map((r) => r.value)).toEqual([1, 1]);
});

it("requires explicit cold metadata and an exact match even when a hint window matches", () => {
  const body: Instr[] = [get(0), { op: "if", blockType: result, then: [...pad, literal(1)], else: [literal(2)] }];
  const bytes = fixture(body);
  expect(apply(bytes).helpers).toHaveLength(0);
  const stale = apply(bytes, [1], fixture([...body, { op: "nop" }]));
  expect(stale.hints).toBe(1);
  expect(stale.helpers).toHaveLength(0);
  expect(apply(bytes, [1]).helpers).toHaveLength(1);
});

it("rejects malformed masks and cold metadata on br_if", () => {
  const bytes = fixture([get(0), { op: "if", blockType: empty, then: pad }, get(1), get(0), { op: "br_if", depth: 0 }]);
  for (const masks of [[1], [4, 0], [1, 2]]) expect(() => apply(bytes, masks)).toThrow(/invalid Wasm branch profile/);
});

it("retains returns, outward branches, exception regions and short arms in the caller", () => {
  const arms: Instr[][] = [
    [...pad, literal(11), { op: "return" }],
    [...pad, literal(11), { op: "br", depth: 1 }],
    [...pad, { op: "try", blockType: empty, body: [], catches: [], catchAll: [] }, literal(11)],
    [literal(11)],
  ];
  for (const then of arms) {
    const bytes = fixture([get(0), { op: "if", blockType: result, then, else: [literal(7)] }]);
    const { run, helpers } = apply(bytes, [1]);
    expect(helpers).toHaveLength(0);
    expect([run(0, 9), run(1, 9)]).toEqual([7, 11]);
  }
});

it("retains a non-null scratch local across a join while moving the independent alternative", () => {
  const write = (value: number): Instr[] => [literal(value), { op: "struct.new", typeIdx: 1 }, set(2)];
  const bytes = fixture(
    [
      ...write(3),
      get(0),
      {
        op: "if",
        blockType: empty,
        then: [...pad, get(1), { op: "if", blockType: empty, then: write(6), else: write(7) }],
        else: [...pad, literal(4), set(1)],
      },
      get(2),
      { op: "struct.get", typeIdx: 1, fieldIdx: 0 },
    ],
    [{ kind: "ref", typeIdx: 1 }],
  );
  const { run, helpers } = apply(bytes, [3, 0]);
  expect([run(0, 0), run(1, 0), run(1, 1)]).toEqual([3, 7, 6]);
  expect(helpers).toHaveLength(1);
});

it("opts into splitting only arms unseen in all four training lanes", () => {
  const bytes = fixture([
    get(0),
    { op: "if", blockType: result, then: [...pad, literal(3)], else: [...pad, literal(9)] },
  ]);
  const lane = (flag: number) => (exports: WebAssembly.Exports) => {
    for (let i = 0; i < 32; i++) (exports.run as CallableFunction)(flag, 0);
  };
  const mask = (a: number, b: number, enabled: boolean, init?: (exports: WebAssembly.Exports) => void) =>
    recordBranchProfile(bytes, [lane(a), lane(b)], init, enabled).functions[0]!.coldArms;
  expect(mask(1, 1, false)).toBeUndefined();
  expect(mask(1, 1, true)).toEqual([2]);
  expect(mask(0, 0, true)).toEqual([1]);
  expect(mask(0, 1, true)).toEqual([0]);
  expect(mask(1, 1, true, lane(0))).toEqual([0]);
});

it("outlines a cold guard sequence and restores the locals live at either exit exactly once", () => {
  const early: Instr[] = [
    ...pad,
    { op: "global.get", index: 0 },
    literal(1),
    { op: "i32.add" },
    { op: "global.set", index: 0 },
    get(1),
    { op: "i32.eqz" },
    { op: "br_if", depth: 1 },
    literal(21),
    set(2),
    { op: "block", blockType: empty, body: [get(1), literal(1), { op: "i32.eq" }, { op: "br_if", depth: 2 }] },
    literal(31),
    set(3),
  ];
  const bytes = fixture(
    [
      literal(11),
      set(2),
      {
        op: "block",
        blockType: empty,
        body: [
          get(0),
          { op: "if", blockType: empty, then: early },
          // The write to local 2 in the cold arm is live only on the early exit.
          get(3),
          literal(1),
          { op: "i32.add" },
          set(2),
        ],
      },
      get(0),
      { op: "if", blockType: empty, then: [literal(0), { op: "drop" }] },
      get(2),
    ],
    [i32, i32],
  );
  const { run, helpers, count, hints, caller } = apply(bytes, [1, 0, 0, 0]);
  expect(helpers).toHaveLength(1);
  expect(hints).toBe(2); // the new exit has no training hint
  expect(caller.body.length).toBeLessThan(80);
  expect([run(0, 2), run(1, 0), run(1, 1), run(1, 2)]).toEqual([1, 11, 21, 32]);
  expect(count.value).toBe(3);
});

it("resumes unconditional exits but leaves ambiguous destinations and loop backedges local", () => {
  const test = (exits: Instr[], loop = false) =>
    fixture([
      {
        op: loop ? "loop" : "block",
        blockType: empty,
        body: [
          {
            op: "block",
            blockType: empty,
            body: [
              get(0),
              { op: "if", blockType: empty, then: [], else: [...pad, literal(51), set(1), ...exits] },
              literal(10),
              set(1),
            ],
          },
          get(1),
          literal(1),
          { op: "i32.add" },
          set(1),
        ],
      },
      get(1),
    ]);
  const { run, helpers } = apply(test([{ op: "br", depth: 2 }]), [2]);
  expect(helpers).toHaveLength(1);
  expect([run(0, 1), run(1, 3)]).toEqual([51, 11]);
  expect(apply(test([get(1), { op: "br_if", depth: 1 }, { op: "br", depth: 2 }]), [2, 0]).helpers).toHaveLength(0);
  expect(apply(test([{ op: "br", depth: 2 }], true), [2]).helpers).toHaveLength(0);
});

it("preserves non-null initialization at a shared early exit", () => {
  const write = (value: number): Instr[] => [literal(value), { op: "struct.new", typeIdx: 1 }, set(2)];
  const exit: Instr[] = [get(1), { op: "br_if", depth: 1 }];
  const check = (before: boolean) =>
    apply(
      fixture(
        [
          ...write(4),
          {
            op: "block",
            blockType: empty,
            body: [
              get(0),
              {
                op: "if",
                blockType: empty,
                then: [...pad, ...(before ? exit : []), ...write(8), ...(before ? [] : exit)],
              },
            ],
          },
          get(2),
          { op: "struct.get", typeIdx: 1, fieldIdx: 0 },
        ],
        [{ kind: "ref", typeIdx: 1 }],
      ),
      [1, 0],
    );
  // The write inside the synthetic exit block cannot initialize a
  // non-defaultable scratch local read after its end.
  const scratch = check(false);
  expect(scratch.helpers).toHaveLength(0);
  expect([scratch.run(1, 1), scratch.run(1, 0), scratch.run(0, 0)]).toEqual([8, 8, 4]);
  // When the early edge needs the incoming value it is a parameter.
  const incoming = check(true);
  expect(incoming.helpers).toHaveLength(1);
  expect([incoming.run(1, 1), incoming.run(1, 0), incoming.run(0, 0)]).toEqual([4, 8, 4]);
});

it("outlines short cold arms only when the caller still saves space after argument moves", () => {
  // Both arms are 22 bytes. Sharing one input across two reads costs one
  // local.get at the call site, whereas passing two inputs costs two.
  const variant = (second: number) =>
    apply(
      fixture([
        get(0),
        {
          op: "if",
          blockType: result,
          then: [...pad.slice(0, 17), get(1), get(second), { op: "i32.add" }],
          else: [literal(9)],
        },
      ]),
      [1],
    );
  const shared = variant(1);
  expect(shared.helpers).toHaveLength(1);
  expect([shared.run(0, 7), shared.run(1, 7)]).toEqual([9, 14]);
  const distinct = variant(0);
  expect(distinct.helpers).toHaveLength(0);
  expect([distinct.run(0, 7), distinct.run(1, 7)]).toEqual([9, 8]);
});
