// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import {
  REMOVED_SEMANTIC_PROVIDER_RELEASE,
  resolveCompileTargetProfile,
  type TargetProfileInput,
} from "../src/target-profile.js";
import { HOST_STRINGS_REMOVED } from "./helpers/removed-host-strings.js";

const cases: ReadonlyArray<readonly [string, TargetProfileInput, ReturnType<typeof resolveCompileTargetProfile>]> = [
  [
    "standalone",
    { target: "standalone" },
    {
      target: "standalone",
      backend: "wasmgc",
      environment: "none",
      capabilityPolicy: "explicit-only",
      semanticProviders: "native-first",
      hostValueInterop: "off",
      strictEnvImportGate: false,
      nativeRegime: true,
      nativeStringsRequiredByPolicy: true,
    },
  ],
  [
    "wasi",
    { target: "wasi" },
    {
      target: "wasi",
      backend: "wasmgc",
      environment: "wasi",
      capabilityPolicy: "explicit-only",
      semanticProviders: "native-first",
      hostValueInterop: "off",
      strictEnvImportGate: true,
      nativeRegime: true, // (#6979 S7-c) WASI lowers with the regime
      nativeStringsRequiredByPolicy: true,
    },
  ],
  [
    "wasi compatibility escape hatch (native-first by default since S6)",
    { target: "wasi", strictNoHostImports: false },
    {
      target: "wasi",
      backend: "wasmgc",
      environment: "wasi",
      capabilityPolicy: "ambient-js",
      semanticProviders: "native-first",
      hostValueInterop: "off",
      strictEnvImportGate: false,
      nativeRegime: true,
      nativeStringsRequiredByPolicy: true,
    },
  ],
  [
    "legacy linear target",
    { target: "linear" },
    {
      target: "linear",
      backend: "linear",
      environment: "unknown",
      capabilityPolicy: "backend-defined",
      semanticProviders: "backend-defined",
      hostValueInterop: "off",
      strictEnvImportGate: false,
      nativeRegime: false,
      nativeStringsRequiredByPolicy: false,
    },
  ],
];

describe("#4396 target policy normalization", () => {
  for (const [name, input, expected] of cases) {
    it(`normalizes ${name}`, () => {
      const profile = resolveCompileTargetProfile(input);
      expect(profile).toEqual(expected);
      expect(Object.isFrozen(profile)).toBe(true);
    });
  }

  it("rejects a contradictory native-first string representation override", () => {
    expect(() => resolveCompileTargetProfile({ semanticProviders: "native-first", nativeStrings: false })).toThrow(
      'semanticProviders: "native-first" conflicts with nativeStrings: false',
    );
  });

  // (#6979 S7) The host-assisted profile and the "auto" alias are gone: every
  // spelling that selected them is a compile error naming the issue and the
  // last release that accepted it.
  it.each([
    ["host-assisted", { semanticProviders: "host-assisted" }],
    ["auto", { semanticProviders: "auto" }],
    ["standalone + host-assisted", { target: "standalone", semanticProviders: "host-assisted" }],
  ])("rejects the removed %s spelling with the S7 message", (_name, input) => {
    expect(() => resolveCompileTargetProfile(input as TargetProfileInput)).toThrow(
      `#6979 removed (last accepted by js2wasm ${REMOVED_SEMANTIC_PROVIDER_RELEASE})`,
    );
  });

  // (#8057) Host strings are gone from every WasmGC target, so the rejection names the backend, not a target.
  it.each([
    ["implicit nativeStrings: false", { nativeStrings: false }],
    ["fast + nativeStrings: false", { fast: true, nativeStrings: false } as TargetProfileInput],
    ["standalone + nativeStrings: false", { target: "standalone", nativeStrings: false } as TargetProfileInput],
    ["wasi + nativeStrings: false", { target: "wasi", nativeStrings: false } as TargetProfileInput],
  ])("rejects %s on the WasmGC backend", (_name, input) => {
    expect(() => resolveCompileTargetProfile(input)).toThrow(HOST_STRINGS_REMOVED);
  });

  it("keeps nativeStrings: false a no-op on the linear backend, which has its own string lowering", () => {
    expect(resolveCompileTargetProfile({ target: "linear", nativeStrings: false })).toEqual(
      resolveCompileTargetProfile({ target: "linear" }),
    );
  });

  it("the compiler surfaces the nativeStrings: false rejection on every WasmGC target", async () => {
    const source = "export function add(a: number, b: number): number { return a + b; }";
    for (const target of ["standalone", "wasi"] as const) {
      await expect(compile(source, { target, nativeStrings: false })).rejects.toThrow(HOST_STRINGS_REMOVED);
    }
  });

  it("the compiler surfaces the S7 rejection", async () => {
    const source = "export function add(a: number, b: number): number { return a + b; }";
    await expect(compile(source, { semanticProviders: "host-assisted" as unknown as "native-first" })).rejects.toThrow(
      "#6979",
    );
  });

  it("publishes a user-declared host function under the universal #4401/#6979 gate", async () => {
    // A user-declared host function is an explicit embedder capability
    // (`declared_function`, #6979), so the gate — which now applies to every
    // WasmGC profile — publishes it whether or not native-first is spelled out.
    const source =
      "declare function hostTick(n: number): number;\nexport function run(): number { return hostTick(1); }";
    for (const options of [{}, { semanticProviders: "native-first" as const }]) {
      const result = await compile(source, options);
      expect(result.success, result.errors.map((error) => error.message).join("; ")).toBe(true);
    }
  });

  it("normalizes the internal codegen boolean projection through the same resolver", () => {
    expect(resolveCompileTargetProfile({ wasi: true })).toEqual(resolveCompileTargetProfile({ target: "wasi" }));
    expect(resolveCompileTargetProfile({ standalone: true })).toEqual(
      resolveCompileTargetProfile({ target: "standalone" }),
    );
    expect(() => resolveCompileTargetProfile({ wasi: true, standalone: true })).toThrow(
      "wasi and standalone are both enabled",
    );
  });

  it("preserves legacy default projections byte-for-byte", async () => {
    const source = "export function add(a: number, b: number): number { return a + b; }";
    const pairs: ReadonlyArray<readonly [TargetProfileInput, TargetProfileInput]> = [
      [{}, { target: "standalone", strictNoHostImports: false }],
      [{ target: "standalone" }, { target: "standalone", strictNoHostImports: false }],
      [{ target: "wasi" }, { target: "wasi", strictNoHostImports: true }],
    ];

    for (const [implicit, explicit] of pairs) {
      const left = await compile(source, implicit);
      const right = await compile(source, explicit);
      expect(left.success, left.errors.map((error) => error.message).join("; ")).toBe(true);
      expect(right.success, right.errors.map((error) => error.message).join("; ")).toBe(true);
      expect(left.binary).toEqual(right.binary);
    }
  });

  it("(#6708) {} is byte-identical to native-first and emits no legacy or unknown import", async () => {
    const sources = [
      "export function add(a: number, b: number): number { return a + b; }",
      `export function greet(name: string, csv: string): string {
  const parts = csv.split(",");
  const msg = \`Hello, \${name}! You have \${parts.length} items: \${parts.join(" | ")}\`;
  return msg.replace("Hello", "Hi");
}`,
    ];
    for (const source of sources) {
      const implicit = await compile(source, {});
      const nativeFirst = await compile(source, { semanticProviders: "native-first" });
      for (const result of [implicit, nativeFirst]) {
        expect(result.success, result.errors.map((error) => error.message).join("; ")).toBe(true);
      }
      expect(implicit.binary).toEqual(nativeFirst.binary);
      expect(implicit.hostImportSummary?.byClassification.unknown).toBe(0);
      expect(implicit.hostImportSummary?.byClassification.unknown).toBe(0);
    }
  });
});
