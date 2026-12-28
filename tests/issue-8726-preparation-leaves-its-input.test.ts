// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8726 — the preparation reads its input in place. What allows that: no pass and no registry change writes to it.
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AllocSiteRegistry, copyIrPreparationData } from "../src/ir/analysis/alloc-registry.js";
import { irVal, type IrType } from "../src/ir/core/types.js";
import { prepareWholeIrProgram } from "../src/ir/prepared-program/program-preparation.js";
import type { TypedIrProgramInput } from "../src/ir/program/input-contracts.js";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";
import { requireProgram, sourceInput } from "./helpers/typed-program-fixtures.js";

/** What a write to `object` or a freeze of it changes: its frozen state, its keys and the identity of its values. */
function state(object: object): readonly unknown[] {
  const members =
    object instanceof Map || object instanceof Set
      ? [...object.entries()].flat()
      : Reflect.ownKeys(object).flatMap((key) => [key, Object.getOwnPropertyDescriptor(object, key)!.value]);
  return [Object.isFrozen(object), ...members];
}

function states(root: object): Map<object, readonly unknown[]> {
  const seen = new Map<object, readonly unknown[]>();
  const open: unknown[] = [root];
  while (open.length) {
    const value = open.pop();
    if (value === null || typeof value !== "object" || seen.has(value)) continue;
    seen.set(value, state(value));
    open.push(...seen.get(value)!);
  }
  return seen;
}

const observed = vi.hoisted(() => ({ inputs: [] as unknown[], changed: [] as unknown[], published: 0 }));

vi.mock("../src/ir/prepared-program/program-prepare-ir.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/ir/prepared-program/program-prepare-ir.js")>();
  const prepareTypedIrProgram: typeof original.prepareTypedIrProgram = (input, ...rest) => {
    const before = states(input);
    const functions = states(input.ir.functions);
    const result = original.prepareTypedIrProgram(input, ...rest);
    observed.inputs.push(input);
    for (const [object, was] of before) {
      const is = state(object);
      // (#9451) The functions are the preparation's own: it freezes them in place, and changes nothing else in them.
      // Its caller, whose private packet the input is, puts the optimized module in place of the one it lowered.
      if (
        was.length !== is.length ||
        was.some(
          (part, i) =>
            !Object.is(part, is[i]) &&
            !(i === 0 && functions.has(object)) &&
            !(object === input && was[i - 1] === "ir"),
        )
      )
        observed.changed.push(object);
    }
    if (result.kind === "prepared")
      for (const object of states(result.program.ir.functions).keys())
        if (functions.get(object)?.[0] === false) observed.published++;
    return result;
  };
  return { ...original, prepareTypedIrProgram };
});

beforeEach(() => {
  observed.inputs.length = observed.changed.length = observed.published = 0;
});

const programs: Record<string, [source: string, reaches: (input: TypedIrProgramInput) => boolean]> = {
  "closures, objects, strings and a loop": [
    `function add(n) { return function (x) { return x + n; }; }
     var o = { value: add(2)(3), text: "v" }, out = "";
     for (var i = 0; i < 3; i++) out += o.text + i;
     if (out !== "v0v1v2" || o.value !== 5) throw out;`,
    (input) => input.allocations.entries.some((entry) => entry.state === "live" && entry.site.kind === "closure"),
  ],
  "a generator": [
    `function* g(n) { try { yield n; yield* [n + 1]; } finally { n = 0; } }
     for (var x of g(1)) if (x > 2) throw x;`,
    (input) => input.ir.functions.some((fn) => fn.funcKind === "generator"),
  ],
  "a regular expression literal": [
    `if (!/a(b+)c/.test("xabbcx")) throw 1;`,
    (input) => input.runtimeSupport?.regexpLiterals !== undefined,
  ],
  "a number format": [
    `var n = 255.5; if (n.toFixed(2) !== "255.50") throw n;`,
    (input) => (input.runtimeSupport?.batches.length ?? 0) > 0,
  ],
};

describe("#8726 — the preparation leaves its input as it was", () => {
  it.each(Object.entries(programs))("%s", async (_name, [source, reaches]) => {
    const result = await compile(source + "\nvar k = function () { return 1; }; k();", runnerOptions());
    expect(result.errors.map((error) => error.message)).toEqual([]);
    expect(observed.inputs.some((input) => reaches(input as TypedIrProgramInput))).toBe(true);
    expect(observed.changed).toEqual([]);
    expect(observed.published).toBeGreaterThan(0);
  });

  it("async functions", () => {
    const source = readFileSync(new URL("../website/playground/examples/js/async.ts", import.meta.url), "utf8");
    requireProgram(
      prepareWholeIrProgram({
        ...sourceInput({ "./entry.ts": source }),
        policy: {
          backend: "wasmgc",
          target: "standalone",
          stringConst: { storage: "native" },
          stringConcat: { concat: "native" },
        },
        nativeStringValueProjection: "standalone-native",
        promiseDelayProjection: "standalone-native",
        asyncFamilyProjection: "standalone-native",
      }),
    );
    const [input] = observed.inputs as TypedIrProgramInput[];
    expect(input!.ir.functions.some((fn) => fn.funcKind === "async")).toBe(true);
    expect(observed.changed).toEqual([]);
  });

  it("a registry over a snapshot changes its own rows only", () => {
    const f64 = irVal({ kind: "f64" });
    const closure = { kind: "closure", signature: { params: [], returnType: f64 } } as Extract<
      IrType,
      { kind: "closure" }
    >;
    const source = new AllocSiteRegistry();
    const retyped = source.fresh("closure", closure);
    const [aliased, retired, annotated] = [f64, f64, f64].map((type) => source.fresh("object", type)) as [
      typeof retyped,
      typeof retyped,
      typeof retyped,
    ];
    source.annotate(annotated, "escape", "before");
    const snapshot = source.snapshot();
    const before = copyIrPreparationData(snapshot);

    const registry = AllocSiteRegistry.overSnapshot(snapshot);
    const wider = { ...closure, signature: { params: [f64], returnType: f64 } };
    registry.retypeToCarrierForm(retyped, wider);
    registry.alias(aliased, annotated);
    registry.retire(retired);
    registry.annotate(annotated, "escape", "after");

    expect(registry.resolve(retyped)!.type).toBe(wider);
    expect(registry.read(aliased, "escape")).toBe("after");
    expect(snapshot).toEqual(before);
  });
});
