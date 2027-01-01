// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { afterEach, expect, it, vi } from "vitest";
import { preparedBackendOptions } from "../src/compiler/ir-program-presentation.js";
import { watFunction } from "./helpers/wat-functions.js";
import {
  applyTruthinessProfile,
  recordTruthinessCarrier,
  registerTruthinessProfile,
  type TruthinessProfileSite,
  type TruthinessProfile,
} from "../src/backend/wasmgc/program/truthiness-profile.js";
import { compilePreparedBenchmark, compileSharedBenchmark } from "../src/benchmarks/prepared-compile.js";
import { decodeTruthinessSite, recordTruthinessProfile } from "./dogfood/wasmgc-truthiness.js";
import { type ValType } from "../src/ir/types.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { keepStartCode } from "./helpers/dynamic-locals.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { emitGc, neutralModule } from "./helpers/neutral-programs.js";

afterEach(() => vi.restoreAllMocks());

it("maps a Prepared truth use and guards trained carriers without projecting escaping values", async () => {
  // The start calls nothing, and `inspect` is inlined where it is called: its own body is what this test reads.
  keepStartCode();
  const subject = `
    var saved: any = null;
    var reads = 0;
    function inspect(value: any): number { saved = value; return value ? 1 : 0; }
    function select(row: any): any {
      ++reads;
      if (row === 0) return true;
      if (row === 1) return false;
      if (row === 2) return 0;
      if (row === 3) return "";
      if (row === 4) return "value";
      if (row === 5) return null;
      if (row === 6) return {};
      if (row === 7) return -7;
      if (row === 8) return 8;
      if (row === 9) return 0.5;
      if (row === 10) return undefined;
      if (row === 11) return -0;
      return 0 / 0;
    }
    export function probe(row: number): number {
      reads = 0;
      var value: any = select(row);
      return inspect(value) + reads * 10 + (saved === value ? 100 : 0);
    }
  `;
  const options = {
    backend: "wasmgc",
    target: "standalone",
    fileName: "main.ts",
    wholeProgram: { kind: "prepared-program-required", version: 1 },
    optimize: false,
    emitWat: true,
    sourceMap: false,
  } as const;
  const baseline = await compileAfterRpc(subject, options);
  const mapped = await compileAfterRpc(subject, { ...options, truthinessProfiling: { mode: "map" } });
  for (const result of [baseline, mapped]) {
    expect(result.errors.map((error) => error.message)).toEqual([]);
    expect(requiredPreparedEmission(result)?.target).toBe("standalone");
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
  }
  expect(baseline.wat).not.toContain("__truth_pgo_");
  const functions = mapped.wat!.split(/^ {2}\(func /m).slice(1);
  const inspectBody = (result: typeof mapped) => watFunction(result.wat!, "inspect");
  const inspect = inspectBody(mapped);
  const siteIndex = functions.findIndex(
    (fn, i) => fn.startsWith("$__truth_pgo_") && new RegExp(`call ${i}\\s*$`, "m").test(inspect),
  );
  expect(siteIndex).toBeGreaterThanOrEqual(0);
  const { sourceId, sourceSha256, unitId, value } = decodeTruthinessSite(
    functions[siteIndex]!.slice(1).split(/\s/, 1)[0]!,
  );
  expect(sourceId).toMatch(/^ir-source:v1:/);
  expect(sourceSha256).toMatch(/^[a-f0-9]{64}$/);
  expect(unitId).toMatch(/^ir-unit:v1:/);
  expect(Number.isInteger(value)).toBe(true);
  type Counts = Omit<TruthinessProfile["sites"][number], keyof TruthinessProfileSite>;
  const use = (digest: string, counts: Counts = { samples: 100, booleanSamples: 100 }) =>
    compileAfterRpc(subject, {
      ...options,
      truthinessProfiling: {
        mode: "use",
        profile: {
          schema: "prepared-truthiness-v1",
          sites: [
            ...Array.from({ length: 64 }, (_, index) => ({
              sourceId,
              sourceSha256: digest,
              unitId,
              value: value + 1000 + index,
              samples: 1000,
              booleanSamples: 1000,
            })),
            { sourceId, sourceSha256: digest, unitId, value, ...counts },
          ],
        },
      },
    });
  const hot = await use(sourceSha256);
  const stale = await use("0".repeat(64));
  const ordinary = await use(sourceSha256, {
    samples: 100,
    booleanSamples: 1,
    ordinarySamples: 86,
    nullSamples: 12,
  });
  const integers = await use(sourceSha256, { samples: 100, booleanSamples: 0, i31Samples: 98 });
  expect(hot.errors.map((error) => error.message)).toEqual([]);
  expect(requiredPreparedAbortBodies(hot)).toEqual([]);
  const hotFunctions = hot.wat!.split(/^ {2}\(func /m).slice(1);
  const fast = inspectBody(hot);
  const fallback = hotFunctions.findIndex((fn) => fn.startsWith("$__is_truthy "));
  expect(fallback).toBeGreaterThanOrEqual(0);
  expect(fast).toContain("ref.test");
  expect(fast).toContain("struct.get");
  expect(fast).toMatch(new RegExp(`call ${fallback}\\s*$`, "m"));
  expect(fast).not.toContain("truthProfileOperand"); // The immediately preceding local.get can be reused.
  expect(hot.wat).not.toContain("__truth_pgo_");
  // Bound the byte cost of this one inline site and prevent a hidden callee.
  expect(hotFunctions).toHaveLength(baseline.wat!.split(/^ {2}\(func /m).length - 1);
  expect(hot.binary.length - baseline.binary.length).toBeLessThan(64);
  expect(stale.binary).toEqual(baseline.binary);
  const counts = { samples: 100, booleanSamples: 0, ordinarySamples: 35, anyValueSamples: 65 };
  const mixed = await use(sourceSha256, counts);
  expect((await use("0".repeat(64), counts)).binary).toEqual(baseline.binary);
  const reversed = await use(sourceSha256, {
    samples: 100,
    booleanSamples: 0,
    ordinarySamples: 68,
    anyValueSamples: 30,
  });
  const anyOnly = await use(sourceSha256, { samples: 100, booleanSamples: 0, anyValueSamples: 99 });
  for (const result of [mixed, reversed, anyOnly]) {
    const body = inspectBody(result);
    expect(body.match(/ref.test/g)).toHaveLength(result === anyOnly ? 1 : 2);
    expect(body).toContain("i32.gt_u");
    expect(body).toContain("struct.get");
    expect(body).toContain("call " + fallback);
  }
  const ordinaryBody = inspectBody(ordinary);
  const integerBody = inspectBody(integers);
  expect(ordinaryBody.match(/ref.test/g)).toHaveLength(1);
  expect(ordinaryBody).not.toContain("ref.is_null");
  expect(integerBody.match(/ref.test/g)).toHaveLength(1);
  expect(integerBody).toContain("i31.get_s");
  for (const body of [ordinaryBody, integerBody]) expect(body).toMatch(new RegExp(`call ${fallback}\\s*$`, "m"));
  for (const result of [baseline, mapped, hot, ordinary, integers, mixed, reversed, anyOnly]) {
    expect(result.errors.map((error) => error.message)).toEqual([]);
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(result.binary)));
    (exports.__module_init as (() => void) | undefined)?.();
    expect(Array.from({ length: 13 }, (_, row) => (exports.probe as (row: number) => number)(row))).toEqual([
      111, 110, 110, 110, 111, 110, 111, 111, 111, 111, 110, 110, 10,
    ]);
  }
}, 60_000);

it.each(["direct", "single"] as const)(
  "trains %s warm probes and still handles unseen values",
  async (form) => {
    // A direct indexed read can settle null before reaching the dynamic condition.
    const subject = `
    // A literal can use a compact record. Keep it as an unseen value alongside an actual ordinary object.
    const list: any[] = [true, null, Object.create(null), 0, "", 2.5, {}];
    ${
      form === "direct"
        ? "export function probe(row: number): number { return list[row] ? 1 : 0; }"
        : `
      function inspect(value: any): number { return value ? 1 : 0; }
      export function probe(row: number): number { return inspect(list[row]); }
    `
    }
  `;
    const program = { files: { "main.ts": subject }, entry: "main.ts" };
    const mapping = { target: "standalone", truthinessProfiling: { mode: "map" } } as const;
    expect(await compilePreparedBenchmark(program, { ...mapping, optimizeLevel: 3 })).toMatchObject({
      ok: false,
      stage: "refused",
    });
    expect(await compilePreparedBenchmark(program, { ...mapping, usesPage: true })).toMatchObject({
      ok: false,
      stage: "refused",
    });
    const map = await compilePreparedBenchmark(program, mapping);
    if (!map.ok) throw new Error(JSON.stringify(map));
    const run = (rows: number[]) => {
      let cold = true;
      return (e: WebAssembly.Exports) => {
        for (const row of cold ? [4, 5] : rows) (e.probe as CallableFunction)(row);
        cold = false;
      };
    };
    const train = (...rows: number[][]) => recordTruthinessProfile(map.binary, rows.map(run), "start");
    const mixed = train([0, 1, 1, 2], [2, 2, 3, 3, 3, 3, 4, 5]);
    // Count exactly the warm rows that reach the dynamic condition.
    const counts = mixed.sites.map(({ samples, booleanSamples, nullSamples, ordinarySamples, i31Samples }) => [
      samples,
      booleanSamples,
      nullSamples,
      ordinarySamples,
      i31Samples,
    ]);
    if (form === "direct") {
      expect(() => train([1, 1])).toThrow("no trained truthiness sites");
      expect(counts).toEqual([[10, 1, 0, 3, 4]]);
    } else expect(counts).toEqual([[12, 1, 2, 3, 4]]);
    const profile = train(Array(10).fill(0), Array(10).fill(0));
    const boolean = mixed.sites.find((site) => site.booleanSamples === 1)!;
    expect(profile.sites).toMatchObject([
      { unitId: boolean.unitId, value: boolean.value, samples: 20, booleanSamples: 20 },
    ]);
    const trained = await compilePreparedBenchmark(program, {
      target: "standalone",
      truthinessProfiling: { mode: "use", profile },
    });
    if (!trained.ok) throw new Error(JSON.stringify(trained));
    const baseline = await compilePreparedBenchmark(program, { target: "standalone" });
    if (!baseline.ok) throw new Error(JSON.stringify(baseline));
    expect(Buffer.from(trained.binary).equals(baseline.binary)).toBe(false);
    expect(() => recordTruthinessProfile(baseline.binary, [run([1]), run([2])], "start")).toThrow(
      "no trained truthiness sites",
    );
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(trained.binary)));
    expect([0, 1, 2, 3, 4, 5, 6].map((row) => (exports.probe as CallableFunction)(row))).toEqual([1, 0, 1, 0, 0, 1, 1]);
    expect(Buffer.from(trained.binary).includes("__truth_pgo_")).toBe(false);
  },
  60_000,
);

it("reuses one scratch for multiple evaluated stack operands in the inline Boolean path", () => {
  const mod = neutralModule();
  const i32: ValType = { kind: "i32" };
  const eq: ValType = { kind: "eqref" };
  const get = { op: "local.get", index: 0 } as const;
  const call = (funcIdx: number) => ({ op: "call", funcIdx }) as const;
  const unitId = "unit";
  const source = { sourceId: "source", sourceSha256: "1".repeat(64) };
  mod.types.push(
    { kind: "struct", fields: [{ name: "value", type: i32, mutable: false }] },
    { kind: "func", params: [eq], results: [i32] },
    { kind: "func", params: [i32], results: [eq] },
    { kind: "func", params: [i32], results: [i32] },
  );
  mod.globals.push({ name: "count", type: i32, mutable: true, init: [{ op: "i32.const", value: 0 }] });
  mod.functions.push(
    {
      name: "check",
      typeIdx: 1,
      exported: false,
      locals: [],
      body: [
        get,
        { op: "object.is", type: 0 },
        {
          op: "if",
          blockType: { kind: "val", type: i32 },
          then: [get, { op: "object.as", type: 0 }, { op: "record.get", type: 0, field: 0 }],
          else: [get, { op: "object.is_null" }, { op: "i32.eqz" }],
        },
      ],
    },
    {
      name: "produce",
      typeIdx: 2,
      exported: false,
      locals: [],
      body: [
        { op: "global.get", index: 0 },
        { op: "i32.const", value: 1 },
        { op: "i32.add" },
        { op: "global.set", index: 0 },
        get,
        {
          op: "if",
          blockType: { kind: "val", type: eq },
          then: [
            { op: "i32.const", value: 0 },
            { op: "record.new", type: 0 },
          ],
          else: [{ op: "i32.const", value: 7 }, { op: "integer.box" }],
        },
      ],
    },
    {
      name: "test",
      typeIdx: 3,
      exported: true,
      locals: [],
      body: [
        ...[0, 1].flatMap((value) => [get, call(1), { ...call(0), truthProfile: { unitId, value } }]),
        { op: "i32.add" },
      ],
    },
  );
  mod.exports.push(
    { name: "test", desc: { kind: "func", index: 2 } },
    { name: "count", desc: { kind: "global", index: 0 } },
  );
  recordTruthinessCarrier(mod.types, { check: 0, boxedBoolean: 0 });
  registerTruthinessProfile(
    mod.types,
    {
      mode: "use",
      profile: {
        schema: "prepared-truthiness-v1",
        sites: [0, 1].map((value) => ({ ...source, unitId, value, samples: 100, booleanSamples: 100 })),
      },
    },
    new Map([[unitId, source]]),
  );
  const optimized = applyTruthinessProfile(mod, mod);
  const target = optimized.functions[2]!;
  expect(optimized.functions).toHaveLength(mod.functions.length);
  expect(target.locals).toEqual([{ name: "truthProfileOperand", type: eq }]);
  expect(target.body.filter((op) => op.op === "local.tee")).toEqual([
    { op: "local.tee", index: 1 },
    { op: "local.tee", index: 1 },
  ]);
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitGc(optimized))));
  const run = exports.test as (flag: number) => number;
  expect(run(1)).toBe(0);
  expect((exports.count as WebAssembly.Global).value).toBe(2);
  expect(run(0)).toBe(2);
  expect((exports.count as WebAssembly.Global).value).toBe(4);
});

it("keeps the existing Boolean budget and separately bounds profiled Ordinary and i31 sites", () => {
  const mod = neutralModule();
  const i32 = { kind: "i32" } as const;
  const eq = { kind: "eqref" } as const;
  const unitId = "unit";
  const source = { sourceId: "source", sourceSha256: "1".repeat(64) };
  mod.types.push(
    { kind: "struct", fields: [{ name: "boolean", type: i32, mutable: false }] },
    { kind: "struct", fields: [] },
    { kind: "func", params: [eq], results: [i32] },
  );
  const rows = Array.from({ length: 90 }, (_, value) => ({
    ...source,
    unitId,
    value,
    samples: 100,
    booleanSamples: value < 70 ? 100 : 0,
    ...(value >= 70 && (value % 2 ? { ordinarySamples: 80, nullSamples: 18 } : { i31Samples: 98 })),
  }));
  mod.functions.push(
    { name: "check", typeIdx: 2, exported: false, locals: [], body: [{ op: "i32.const", value: 1 }] },
    {
      name: "test",
      typeIdx: 2,
      exported: false,
      locals: [],
      body: [
        ...rows.flatMap(({ value }): NeutralInstr[] => [
          { op: "local.get", index: 0 },
          { op: "call", funcIdx: 0, truthProfile: { unitId, value } },
          { op: "drop" },
        ]),
        { op: "i32.const", value: 0 },
      ],
    },
  );
  recordTruthinessCarrier(mod.types, { check: 0, boxedBoolean: 0, ordinaryObject: 1 });
  registerTruthinessProfile(
    mod.types,
    { mode: "use", profile: { schema: "prepared-truthiness-v1", sites: rows } },
    new Map([[unitId, source]]),
  );
  const { body } = applyTruthinessProfile(mod, mod).functions[1]!;
  const guards = body.flatMap((op) => (op.op === "object.is" ? [op.type] : []));
  expect(guards.filter((type) => type === 0)).toHaveLength(64);
  expect(guards.filter((type) => type === 1)).toHaveLength(6);
  expect(guards.filter((type) => type === -20)).toHaveLength(10);
  expect(body.filter((op) => op.op === "call")).toHaveLength(10);

  const useRows = (sites: TruthinessProfile["sites"]) =>
    registerTruthinessProfile(
      mod.types,
      { mode: "use", profile: { schema: "prepared-truthiness-v1", sites } },
      new Map([[unitId, source]]),
    );
  const site = (value: number) => ({ ...source, unitId, value, samples: 100, booleanSamples: 0 });
  useRows([
    { ...site(70), i31Samples: 97 },
    { ...site(71), ordinarySamples: 97 },
    { ...site(73), ordinarySamples: 50, nullSamples: 48 },
  ]);
  expect(applyTruthinessProfile(mod, mod)).toBe(mod);

  const high = { ...site(71), ordinarySamples: 50, anyValueSamples: 50 };
  const low = { ...site(71), samples: 16, booleanSamples: 16 };
  recordTruthinessCarrier(mod.types, { check: 0, boxedBoolean: 0, ordinaryObject: 1, anyValue: 0 });
  for (const pair of [
    [high, low],
    [low, high],
  ]) {
    useRows(pair);
    const chosen = applyTruthinessProfile(mod, mod).functions[1]!.body;
    expect(chosen.filter((op) => op.op === "object.is")).toEqual([{ op: "object.is", type: 0 }]);
  }

  // An ordinary object may emulate undefined. Never assume a truthy result
  // when this program did not register the ordinary-object shortcut.
  recordTruthinessCarrier(mod.types, { check: 0, boxedBoolean: 0, anyValue: 0 });
  useRows([high]);
  expect(applyTruthinessProfile(mod, mod)).toBe(mod);
  useRows([{ ...site(71), ordinarySamples: 98 }]);
  expect(applyTruthinessProfile(mod, mod)).toBe(mod);
});

it.each([
  { anyValueSamples: -1 },
  { anyValueSamples: 60, ordinarySamples: 41 },
  { ordinarySamples: -1 },
  { nullSamples: 0.5 },
  { i31Samples: Number.MAX_SAFE_INTEGER + 1 },
  { ordinarySamples: 81, nullSamples: 20 },
  { ordinarySamples: 99, i31Samples: 2 },
  { booleanSamples: 98, i31Samples: 98 },
  { samples: -1 },
])("rejects malformed or overlapping truthiness sample counts (%j)", (counts) => {
  const mod = neutralModule();
  const unitId = "unit";
  const source = { sourceId: "source", sourceSha256: "1".repeat(64) };
  const row = { ...source, unitId, value: 0, samples: 100, booleanSamples: 0, ...counts };
  expect(() =>
    registerTruthinessProfile(
      mod.types,
      { mode: "use", profile: { schema: "prepared-truthiness-v1", sites: [row] } },
      new Map([[unitId, source]]),
    ),
  ).toThrow("Invalid Prepared truthiness sample");
});

it("preserves single evaluation for a mixed object and AnyValue profile on shared and direct targets", async () => {
  const program = {
    files: {
      "main.ts": `
        let count = 0;
        const list: any[] = [undefined, Object.create(null), false, 1, null, "", "truth", {}];
        function select(n: number): any { count++; return list[n]; }
        function inspect(value: any): number { return value ? 1 : 0; }
        export function probe(n: number): number {
          count = 0;
          const hit = inspect(select(n));
          return count * 10 + hit;
        }
      `,
    },
    entry: "main.ts",
  };
  const map = await compilePreparedBenchmark(program, { target: "standalone", truthinessProfiling: { mode: "map" } });
  if (!map.ok) throw Error(JSON.stringify(map));
  const runs = [0, 1].map((n) => (e: WebAssembly.Exports) => {
    for (let i = 0; i < 16; i++) expect((e.probe as CallableFunction)(n)).toBe(10 + n);
  });
  const profile = recordTruthinessProfile(map.binary, runs, "start");
  expect(profile.sites).toContainEqual(
    expect.objectContaining({ samples: 32, ordinarySamples: 16, anyValueSamples: 16 }),
  );
  const settings = { unsupportedCode: "throw", truthinessProfiling: { mode: "use", profile } } as const;
  const linear = { target: "linear", unsupportedCode: "throw", laneWidth: "open" } as const;
  const untrained = await compilePreparedBenchmark(program, linear);
  const trained = await compilePreparedBenchmark(program, { ...linear, ...settings });
  if (!untrained.ok) throw Error(untrained.error);
  if (!trained.ok) throw Error(trained.error);
  const stale = await compilePreparedBenchmark(program, {
    ...linear,
    truthinessProfiling: {
      mode: "use",
      profile: { ...profile, sites: profile.sites.map((row) => ({ ...row, sourceSha256: "0".repeat(64) })) },
    },
  });
  if (!stale.ok) throw Error(stale.error);
  expect(Buffer.from(stale.binary).equals(untrained.binary)).toBe(true);
  const before = await compileSharedBenchmark(program);
  const after = await compileSharedBenchmark(program, settings);
  for (const [key, a, b] of [
    ["direct linear", untrained, trained],
    ["standalone", before.standalone, after.standalone],
    ["shared linear", before.linear, after.linear],
  ] as const) {
    if (!a.ok || !b.ok) throw Error(JSON.stringify([a.ok ? null : a, b.ok ? null : b]));
    expect(Buffer.from(a.binary).equals(b.binary), key).toBe(false);
    expect(b.binary.length - a.binary.length, key).toBeLessThan(80);
    expect(Buffer.from(b.binary).includes("__truth_pgo_"), key).toBe(false);
    for (const item of [a, b]) {
      const mod = new WebAssembly.Module(Uint8Array.from(item.binary));
      expect(WebAssembly.Module.imports(mod)).toEqual([]);
      const e = new WebAssembly.Instance(mod).exports;
      (e.__module_init as CallableFunction | undefined)?.();
      expect([0, 1, 2, 3, 4, 5, 6, 7].map((i) => (e.probe as CallableFunction)(i))).toEqual([
        10, 11, 10, 11, 10, 10, 11, 11,
      ]);
    }
  }
}, 120000);

it("keeps truthiness profile use off WASI and rejects linear collection, page imports and call profiles", async () => {
  const subject = { files: { "main.ts": "export const probe = () => 1;" }, entry: "main.ts" };
  const use = { mode: "use", profile: { schema: "prepared-truthiness-v1", sites: [] } } as const;
  for (const options of [
    { target: "wasi", truthinessProfiling: use },
    { truthinessProfiling: { mode: "map" } },
    { truthinessProfiling: use, usesPage: true },
    { truthinessProfiling: use, callTargetProfiling: { schema: "prepared-call-targets-v1", sites: [] } },
  ] as const) {
    expect(await compilePreparedBenchmark(subject, { target: "linear", ...options })).toMatchObject({
      ok: false,
      stage: "refused",
    });
  }
});

it("limits direct linear profile use even when WASI projects to the standalone runtime", () => {
  const options = {
    target: "linear",
    truthinessProfiling: { mode: "use", profile: { schema: "prepared-truthiness-v1", sites: [] } },
  } as const;
  const project = (input: Parameters<typeof preparedBackendOptions>[0]) =>
    preparedBackendOptions(input, "linear", "standalone");
  expect(project(options).mapTruthinessSites).toBe(true);
  for (const invalid of [
    { ...options, environment: "wasi" },
    { ...options, directPage: { batching: false, tag: "div", writes: [] } },
    { ...options, truthinessProfiling: { mode: "map" } },
    { ...options, callTargetProfiling: { schema: "prepared-call-targets-v1", sites: [] } },
  ] as const) {
    expect(project(invalid).mapTruthinessSites).toBeUndefined();
    expect(project(invalid).mapCallTargetSites).toBeUndefined();
  }
});
