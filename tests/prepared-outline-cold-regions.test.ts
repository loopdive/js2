// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { outlineColdRegions, type ColdRegionProfile } from "../src/backend/wasmgc/program/outline-cold-regions.js";
import { bundleArtifactHash } from "../src/bundle-manifest.js";
import { emittedFunctionBodies } from "../src/wasm/code-immediates.js";
import { buildStandardTryTable } from "../src/wasm/physical/exception-control.js";
import { COMPARABLE_OBJECT } from "../src/wasm/model/neutral-instructions.js";
import type { NeutralInstr, PlainInstr } from "../src/wasm/model/neutral-instructions.js";
import { emitGc, neutralModule, type NeutralModule } from "./helpers/neutral-programs.js";

const i32 = { kind: "i32" } as const;
const eqref = { kind: "eqref" } as const;
const empty = { kind: "empty" } as const;
const result = { kind: "val", type: i32 } as const;
const n = (value: number): PlainInstr => ({ op: "i32.const", value });
const get = (index: number): PlainInstr => ({ op: "local.get", index });
const set = (index: number): PlainInstr => ({ op: "local.set", index });
const tee = (index: number): PlainInstr => ({ op: "local.tee", index });
const nil: NeutralInstr = { op: "object.null", type: COMPARABLE_OBJECT };
const globalGet: NeutralInstr = { op: "global.get", index: 0 };
const globalSet: NeutralInstr = { op: "global.set", index: 0 };
const isNull: NeutralInstr = { op: "object.is_null" };
const effect: NeutralInstr[] = [globalGet, n(1), { op: "i32.add" }, globalSet];
const work = (): NeutralInstr[] => Array.from({ length: 28 }, () => effect).flat();
const guardedValue: NeutralInstr[] = [
  get(0),
  n(0),
  { op: "i32.gt_s" },
  { op: "if", blockType: { kind: "val", type: eqref }, then: [n(1), { op: "integer.box" }], else: [nil] },
];

it("bounds profile bodies to their declared code section", () => {
  const bodies = (...payload: number[]) => [
    ...emittedFunctionBodies(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0, 10, payload.length, ...payload, 0, 0)),
  ];
  expect(bodies(1, 2, 0, 11)).toEqual([Uint8Array.of(0, 11)]);
  expect(() => bodies(1, 3, 0, 11)).toThrow(/truncated/);
  expect(() => bodies(1, 0x80)).toThrow(/truncated/);
  expect(() => bodies(0, 11)).toThrow(/length/);
});

function fixture(body: NeutralInstr[]): NeutralModule {
  const mod = neutralModule();
  mod.types.push({ kind: "func", params: [i32], results: [i32] }, { kind: "func", params: [], results: [] });
  mod.functions.push({ name: "run", typeIdx: 0, body, locals: [{ name: "scratch", type: i32 }], exported: true });
  mod.globals.push({ name: "effects", type: i32, mutable: true, init: [n(0)] });
  mod.exports.push(
    { name: "run", desc: { kind: "func", index: 0 } },
    { name: "effects", desc: { kind: "global", index: 0 } },
  );
  return mod;
}

function start(mod: NeutralModule) {
  const exports = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitGc(mod)))).exports;
  return { run: exports.run as (x: number) => number, effects: exports.effects as WebAssembly.Global };
}

function apply(mod: NeutralModule, ...sites: ColdRegionProfile["functions"][number]["sites"]) {
  const bodySha256 = bundleArtifactHash([...emittedFunctionBodies(emitGc(mod))][0]!);
  return outlineColdRegions(
    mod,
    { schema: "wasmgc-cold-if-v1", functions: [{ name: "run", bodySha256, sites }] },
    new Map([[0, bodySha256]]),
  );
}
const cold = (ifIndex: number) => ({ ifIndex, thenHits: [0, 0], elseHits: [32, 127] });

it("moves a nested failure arm with typed live inputs and private owned scratch", () => {
  const before = fixture([
    {
      op: "block",
      blockType: result,
      body: [
        ...guardedValue,
        isNull,
        {
          op: "if",
          blockType: result,
          then: [
            get(0),
            set(1),
            ...work(),
            get(0),
            n(0),
            { op: "i32.lt_s" },
            { op: "if", blockType: empty, then: [{ op: "unreachable" }] },
            get(1),
            globalGet,
            { op: "i32.add" },
          ],
          else: [n(14)],
        },
      ],
    },
  ]);
  const after = apply(before, cold(1));
  expect(after.functions[1]!.name).toMatch(/^__module_cold_chunk_region_/);
  expect(after.functions[0]!.locals).toEqual([]);
  expect(after.functions[1]!.locals).toEqual([{ name: "scratch", type: i32 }]);
  for (const mod of [before, after]) {
    const { run, effects } = start(mod);
    expect(run(2)).toBe(14);
    expect(effects.value).toBe(0);
    expect(run(0)).toBe(28);
    expect(() => run(-1)).toThrow(WebAssembly.RuntimeError);
    expect(effects.value).toBe(56);
  }
});

it("requires matching identity and all-cold counts, and shares disjoint identical arms", () => {
  const branch = (): NeutralInstr[] => [get(0), { op: "if", blockType: empty, then: work(), else: [n(3), globalSet] }];
  const before = fixture([...branch(), ...branch(), globalGet]);
  const bodySha256 = bundleArtifactHash([...emittedFunctionBodies(emitGc(before))][0]!);
  const profile: ColdRegionProfile = {
    schema: "wasmgc-cold-if-v1",
    functions: [{ name: "run", bodySha256, sites: [cold(0), cold(1)] }],
  };
  expect(outlineColdRegions(before, profile, new Map([[0, "stale"]]))).toBe(before);
  const hot = { ...cold(0), thenHits: [0, 1] };
  expect(apply(before, hot)).toBe(before);
  expect(apply(before, cold(0), cold(0))).toBe(before);
  const after = apply(before, cold(0), cold(1));
  expect(after.functions).toHaveLength(2);
  expect(
    after.functions[0]!.body.filter((op) => op.op === "if" && op.then[0]?.op === "call" && op.then[0].funcIdx === 1),
  ).toHaveLength(2);
  expect(start(after).run(1)).toBe(56);
  expect(start(after).run(0)).toBe(3);
});

it("keeps a local written and reused solely in a cold arm across enclosing loop iterations", () => {
  const before = fixture([
    {
      op: "loop",
      blockType: empty,
      body: [
        nil,
        isNull,
        {
          op: "if",
          blockType: empty,
          then: [get(1), n(1), { op: "i32.add" }, tee(1), ...work(), globalSet],
          else: [n(3), globalSet],
        },
        get(0),
        n(1),
        { op: "i32.sub" },
        tee(0),
        { op: "br_if", depth: 0 },
      ],
    },
    globalGet,
  ]);
  expect(apply(before, cold(0))).toBe(before);
  expect(start(before).run(3)).toBe(3);
});

it("keeps exceptional or outward control and writes visible to the original handler", () => {
  const failure: NeutralInstr[] = [n(5), set(1), ...work(), { op: "throw", tagIdx: 0 }];
  const before = fixture([
    buildStandardTryTable(
      empty,
      [nil, isNull, { op: "if", blockType: empty, then: failure, else: [n(3), globalSet] }],
      [{ kind: "catch_all", body: [] }],
    ),
    get(1),
  ]);
  before.tags.push({ typeIdx: 1, name: "failure" });
  expect(apply(before, cold(0))).toBe(before);
  expect(start(before).run(0)).toBe(5);
  const escaping = fixture([
    {
      op: "block",
      blockType: result,
      body: [
        nil,
        isNull,
        { op: "if", blockType: result, then: [...work(), n(7), { op: "br", depth: 1 }], else: [n(3)] },
      ],
    },
  ]);
  expect(apply(escaping, cold(0))).toBe(escaping);
  expect(start(escaping).run(0)).toBe(7);
});

it("retains terminal effects and original tail recursion without carrying dead writes back", () => {
  const before = fixture([
    n(15),
    set(1),
    get(0),
    {
      op: "if",
      blockType: empty,
      then: [
        get(1),
        n(1),
        { op: "i32.add" },
        set(1),
        ...work(),
        get(0),
        n(1),
        { op: "i32.sub" },
        { op: "return_call", funcIdx: 0 },
      ],
      else: [get(1), globalSet],
    },
    get(1),
  ]);
  const after = apply(before, cold(0));
  expect(after.functions[1]!.body.at(-1)).toMatchObject({ op: "return_call", funcIdx: 0 });
  expect(after.functions[0]!.body.find((op) => op.op === "if")).toMatchObject({
    then: [get(1), get(0), { op: "return_call", funcIdx: 1 }],
  });
  expect(start(after).run(25_000)).toBe(15);
  expect(start(before).run(25_000)).toBe(15);
  const returning = fixture([
    get(0),
    { op: "if", blockType: empty, then: [...work(), n(9), { op: "return" }], else: [n(5), globalSet] },
    n(3),
  ]);
  const optimized = apply(returning, cold(0));
  expect(optimized.functions[1]!.body.at(-1)?.op).toBe("return");
  expect(start(optimized).run(1)).toBe(9);
  expect(start(optimized).run(0)).toBe(3);
});
