// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { prepareWholeIrProgram } from "../src/ir/prepared-program/program-preparation.js";
import { decodePreparedIrProgram, encodePreparedIrProgram } from "../src/ir/prepared-program/program-codec.js";
import { planPreparedNativeAsyncFrame } from "../src/ir/program/prepared-native-async-frame-plan.js";
import type { PreparedNativeFrameInput } from "../src/ir/program/prepared-async-frame-contracts.js";
import { planPreparedHostAsyncFrame } from "../src/ir/program/prepared-async-frame-plan.js";
import { sourceInput, requireProgram } from "./helpers/typed-program-fixtures.js";
import { irUnitCallableBindingId } from "../src/ir/core/callable-bindings.js";

const policy = {
  backend: "wasmgc",
  target: "standalone",
  stringConst: { storage: "native" },
  stringConcat: { concat: "native" },
  numberBoundary: { box: "native", unbox: "native" },
} as const;
const sources = {
  number:
    "export async function run(seed:number):Promise<number>{const first=await seed; const second=await first; return second;}",
  live: "export async function run(seed:number):Promise<number>{const first=await(seed+1); const second=await(first+2); return seed+first+second;}",
  empty: "export async function run():Promise<void>{await 1;}",
};
const programs = new Map<string, ReturnType<typeof requireProgram>>();
beforeAll(() => {
  vi.stubEnv("JS2WASM_IR_GVN", "0");
  try {
    for (const [name, source] of Object.entries(sources))
      programs.set(name, requireProgram(prepareWholeIrProgram({ ...sourceInput({ "./entry.ts": source }), policy })));
  } finally {
    vi.unstubAllEnvs();
  }
});

function input(name = "number", replay = false): PreparedNativeFrameInput {
  const original = programs.get(name)!;
  const program = replay ? decodePreparedIrProgram(encodePreparedIrProgram(original)) : original;
  const fn = program.runtime[0]!.prepared.functions.find((f) => f.name === "run")!;
  const anchor = program.inventory.sources.find((s) => s.kind === "entry")!;
  return {
    fn,
    backend: "wasmgc",
    target: "standalone",
    abiEntries: program.abi.entries,
    anchor,
    declarationOrderStart:
      Math.max(
        ...program.abi.entries
          .filter((r) => r.plan.order.sourceOrder === anchor.order)
          .map((r) => r.plan.order.declarationOrder),
      ) + 1,
  };
}
function planned(value = input()) {
  const outcome = planPreparedNativeAsyncFrame(value);
  if (outcome.kind !== "planned") throw Error(outcome.detail);
  return outcome.plan;
}
describe("native frame plans from source-owned prepared IR", () => {
  it.each(Object.keys(sources))(
    "preserves %s source planning through codec replay without host publication",
    (name) => {
      const plan = planned(input(name));
      expect(planned(input(name, true))).toEqual(plan);
      expect(plan.kind).toBe("native");
      expect(plan.owner).toBe(input(name).fn.unitId);
      expect(plan.primary.bindingId).toBe(irUnitCallableBindingId(plan.owner));
      expect(plan.frame.fields[plan.resultField]!.type).toEqual({ kind: "native-promise" });
      expect(plan.entries).toHaveLength(4);
      expect(plan.entries.map((e) => e.slotSpace)).toEqual(["type", "function", "function", "function"]);
      expect(
        plan.entries.every(
          (e) => e.intent.kind !== "export" && !(e.intent.kind === "callable" && e.intent.origin === "import"),
        ),
      ).toBe(true);
      expect(plan).not.toHaveProperty("imports");
      expect(plan).not.toHaveProperty("callbacks");
      expect(Object.isFrozen(plan)).toBe(true);
      expect(plan.bridges.map((b) => b.role)).toContain("number.box");
    },
  );
  it("plans actual native number conversion at suspend/resume and live spill storage", () => {
    const plan = planned(input("live"));
    expect(plan.bridges.map((b) => b.role)).toEqual(["number.box", "number.unbox"]);
    expect(plan.conversions).toEqual([
      { from: { kind: "f64" }, to: { kind: "externref" }, operation: { kind: "native-helper", role: "number.box" } },
      { from: { kind: "externref" }, to: { kind: "f64" }, operation: { kind: "native-helper", role: "number.unbox" } },
    ]);
    expect(plan.values.some((v) => v.spill !== undefined)).toBe(true);
    expect(plan.calls.length).toBeGreaterThan(0);
    expect(plan.undefinedSource).toEqual({ kind: "not-required" });
  });
  it("requires the canonical undefined provider for a bare return", () => {
    const plan = planned(input("empty"));
    expect(plan.undefinedSource).toEqual({ kind: "native-helper", role: "async.value.undefined" });
    expect(plan.bridges.map((b) => b.role)).toContain("async.value.undefined");
  });
  it.each(["host", "wasi", "strict-no-host"] as const)("does not reinterpret target %s as standalone", (target) => {
    expect(planPreparedNativeAsyncFrame({ ...input(), target })).toMatchObject({
      kind: "unsupported",
      feature: "prepared-native-async-frame",
    });
  });
  it("plans the same frame for linear memory", () => {
    const plan = planPreparedNativeAsyncFrame(input());
    expect(plan.kind).toBe("planned");
    expect(planPreparedNativeAsyncFrame({ ...input(), backend: "linear" })).toEqual(plan);
  });
  it("rejects host callback publication and missing primary ABI", () => {
    const value = input();
    expect(planPreparedNativeAsyncFrame({ ...value, callbacks: {} } as PreparedNativeFrameInput)).toMatchObject({
      kind: "unsupported",
      detail: "native frames cannot publish host callbacks",
    });
    expect(planPreparedNativeAsyncFrame({ ...value, abiEntries: [] })).toMatchObject({
      kind: "unsupported",
      detail: "missing primary callable ABI",
    });
    expect(
      planPreparedHostAsyncFrame({
        ...value,
        callbacks: { fulfill: 1, reject: 2, occupiedIds: [], occupiedNames: [] },
      }),
    ).toMatchObject({ kind: "unsupported", feature: "prepared-host-async-frame" });
  });
  it("rejects a foreign runtime attachment before emitting declarations", () => {
    const value = input();
    expect(() =>
      planPreparedNativeAsyncFrame({ ...value, fn: { ...value.fn, asyncRuntime: input("live").fn.asyncRuntime } }),
    ).toThrow("IR async runtime attachment");
  });
  it("rejects changed selected providers instead of inventing bridge functions", () => {
    const value = input();
    const runtime = value.fn.asyncRuntime!;
    const providers = runtime.providers!.filter((p) => p.feature !== "promise.number.bridge");
    expect(() =>
      planPreparedNativeAsyncFrame({
        ...value,
        fn: { ...value.fn, asyncRuntime: Object.freeze({ ...runtime, providers: Object.freeze(providers) }) },
      }),
    ).toThrow("IR async runtime attachment");
  });
});
