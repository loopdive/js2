// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { buildHostImportInventory } from "../src/host-import-policy.js";
import { compile } from "../src/index.js";
import { createEmptyModule, type Import } from "../src/ir/types.js";

const FUNCTION: Import["desc"] = { kind: "func", typeIdx: 0 };

function classify(module: string, name: string, desc = FUNCTION) {
  const mod = createEmptyModule();
  mod.imports.push({ module, name, desc });
  const { classification, family } = buildHostImportInventory(mod)[0]!;
  return `${classification}: ${family}`;
}

describe("#4401 host import policy inventory", () => {
  it.each([
    ["env", "__date_now", "platform-capability: clock"],
    ["env", "__monotonic_now", "platform-capability: monotonic-clock"],
    ["env", "__wake_after", "platform-capability: wake"],
    ["env", "__random_bits", "platform-capability: randomness"],
    ["env", "__page_exchange", "platform-capability: page"],
    ["wasi_snapshot_preview1", "clock_time_get", "platform-capability: clock"],
    ["wasi_snapshot_preview1", "fd_write", "platform-capability: wasi_snapshot_preview1"],
    ["env", "string_trim", "unknown: undeclared-import"],
    ["other", "__date_now", "unknown: undeclared-import"],
  ])("%s.%s is %s", (module, name, expected) => {
    expect(classify(module, name)).toBe(expected);
  });

  it("publishes a Promise subclass on the native provider with no implicit semantic fallback", async () => {
    const source = `
      class P<T> extends Promise<T> {}
      export async function run(): Promise<number> {
        return await P.resolve(1).then((value) => value + 1);
      }
    `;

    // (#5385 S5) Under the native regime — the default for native-first in a JS
    // environment — this source lowers on the native Promise provider and
    // publishes with zero legacy/unknown imports.
    const native = await compile(source, {
      fileName: "issue-4401-native-first-regime.ts",
      semanticProviders: "native-first",
    });
    expect(native.success, native.errors.map((error) => error.message).join("; ")).toBe(true);
    expect(native.hostImportSummary?.byClassification.unknown).toBe(0);
  });

  it("knows the linker's exception tag by its kind, not by its name alone (#6707)", () => {
    expect(classify("env", "__exn", { kind: "tag", typeIdx: 0 })).toBe("instance-lifecycle: shared-exception-tag");
    expect(classify("env", "__exn")).toBe("unknown: undeclared-import");
  });

  it("keeps a standalone generator on the native carrier whether or not native-first is spelled out", async () => {
    // Historical note: this test once pinned a transitional state in which the
    // standalone target still leaked `__create_generator` unless native-first
    // was explicit, and the explicit selection was refused. The native
    // generator carrier has since landed (#3178 lineage), so both selections
    // now publish the same host-free module. Kept as a guard against either
    // arm regressing to a host semantic import.
    const source = `
      export function run(): number {
        const make = function* () { return arguments.length; };
        return make(1).next().value;
      }
    `;

    for (const semanticProviders of [undefined, "native-first"] as const) {
      const result = await compile(source, {
        fileName: `issue-4401-standalone-generator-${semanticProviders ?? "auto"}.ts`,
        target: "standalone",
        ...(semanticProviders ? { semanticProviders } : {}),
        skipSemanticDiagnostics: true,
      });
      expect(result.success, result.errors.map((error) => error.message).join("; ")).toBe(true);
      expect(result.targetProfile?.semanticProviders).toBe("native-first");
      expect(result.hostImportSummary?.total).toBe(0);
      expect(result.hostImportSummary?.byClassification.unknown).toBe(0);
    }
  });
});

describe("#6979 universal publication gate", () => {
  it("moves the strict gc build onto the native regime", async () => {
    const result = await compile(`export function run(): number { return 1; }`, {
      fileName: "issue-6979-strict.ts",
      strictNoHostImports: true,
    });
    expect(result.success).toBe(true);
    expect(result.targetProfile?.nativeRegime).toBe(true);
  });
});
