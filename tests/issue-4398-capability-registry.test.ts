// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { compile, validatePlatformCapabilityRequirements } from "../src/index.js";

describe("#4398 explicit platform capability requirements", () => {
  it("projects the clock and randomness contracts onto the WASI provider", async () => {
    const source = `
      export function sample(): number {
        return Date.now() + Math.random();
      }
    `;
    const wasi = await compile(source, { fileName: "issue-4398-wasi.ts", target: "wasi" });
    expect(wasi.success, wasi.errors.map((error) => error.message).join("; ")).toBe(true);
    expect(wasi.capabilityProviderDiagnostics).toEqual([]);

    const wasiRequirements = new Map(
      (wasi.capabilityRequirements ?? []).map((requirement) => [requirement.id, requirement]),
    );
    for (const id of ["clock", "randomness"]) {
      const wasiRequirement = wasiRequirements.get(id);
      expect(wasiRequirement).toMatchObject({
        id,
        abiNamespace: `js2wasm:capability/${id}`,
        abiVersion: 1,
        selectedProviders: ["wasi-preview1"],
        compatibleProviders: ["wasi-preview1", "embedder"],
      });
      expect(wasiRequirement?.imports.every((entry) => entry.params && entry.results)).toBe(true);
    }
  });

  it("keeps value adapters and semantic fallbacks out of capability authority", async () => {
    const result = await compile(`export function trim(value: string): string { return value.trim(); }`, {
      fileName: "issue-4398-no-capability.ts",
      semanticProviders: "native-first",
    });
    expect(result.success, result.errors.map((error) => error.message).join("; ")).toBe(true);
    expect(result.capabilityRequirements).toEqual([]);
    expect(result.capabilityProviderDiagnostics).toEqual([]);
  });

  it("executes clock and randomness through the selected WASI provider", async () => {
    const source = `export function sample(): number { return Date.now() + Math.random(); }`;
    const wasi = await compile(source, { fileName: "issue-4398-wasi-provider.ts", target: "wasi" });
    expect(wasi.success, wasi.errors.map((error) => error.message).join("; ")).toBe(true);
    await expect(WebAssembly.instantiate(wasi.binary, {})).rejects.toThrow(/wasi_snapshot_preview1/);
    const wasiState: { memory?: WebAssembly.Memory } = {};
    let clockCalls = 0;
    let randomCalls = 0;
    const { instance: wasiInstance } = await WebAssembly.instantiate(wasi.binary, {
      wasi_snapshot_preview1: {
        fd_write: () => 0,
        proc_exit: () => 0,
        poll_oneoff: () => 0,
        clock_time_get(_clockId: number, _precision: bigint, outPointer: number): number {
          clockCalls++;
          new DataView(wasiState.memory!.buffer).setBigUint64(outPointer, 1_234_000_000n, true);
          return 0;
        },
        random_get(pointer: number, length: number): number {
          randomCalls++;
          new Uint8Array(wasiState.memory!.buffer, pointer, length).fill(0);
          return 0;
        },
      },
    });
    wasiState.memory = wasiInstance.exports.memory as WebAssembly.Memory;
    (wasiInstance.exports._start as () => void)();
    expect((wasiInstance.exports.sample as () => number)()).toBeCloseTo(1234, 6);
    expect({ clockCalls, randomCalls }).toEqual({ clockCalls: 1, randomCalls: 1 });
  });

  it("detects provider environment, version, and signature drift", async () => {
    const result = await compile(`export function now(): number { return Date.now(); }`, {
      fileName: "issue-4398-provider-drift.ts",
      target: "wasi",
    });
    const clock = result.capabilityRequirements?.find(({ id }) => id === "clock");
    expect(clock).toBeDefined();

    const drifted = {
      ...clock!,
      abiVersion: 2 as unknown as 1,
      imports: clock!.imports.map((entry) => ({ ...entry, results: ["i64"] })),
    };
    expect(validatePlatformCapabilityRequirements([drifted], "none")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ capability: "clock", code: "abi-version-mismatch" }),
        expect.objectContaining({ capability: "clock", provider: "wasi-preview1", code: "unsupported-environment" }),
        expect.objectContaining({ capability: "clock", provider: "wasi-preview1", code: "provider-import-mismatch" }),
      ]),
    );
  });

  it("emits a stable host-free explanation when no provider is required", async () => {
    const source = `export function answer(): number { return 42; }`;
    const first = await compile(source, { fileName: "issue-4398-explain-a.ts", target: "standalone" });
    const second = await compile(source, { fileName: "issue-4398-explain-b.ts", target: "standalone" });
    expect(first.explanation).toMatchObject({
      schemaVersion: 1,
      status: "host-free-wasm",
      hostImports: { total: 0 },
      capabilities: [],
      capabilityDiagnostics: [],
    });
    expect(JSON.stringify(first.explanation)).toBe(JSON.stringify(second.explanation));
  });
});
