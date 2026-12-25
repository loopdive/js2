// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9195) `compile(source, { ir: true })`: a program that reads the clock asks its embedder, on both backends.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { buildCompiledImports, wrapCompiledExports } from "../src/runtime.js";

const NOW = Date.UTC(2026, 11, 25, 13, 5, 6, 789);

async function build(source: string, target: "standalone" | "linear") {
  const result = await compile(source, { ir: true, target });
  expect(result.errors).toEqual([]);
  expect(result.capabilityProviderDiagnostics ?? []).toEqual([]);
  return result;
}

async function load(source: string, target: "standalone" | "linear", dateNow = () => NOW) {
  const result = await build(source, target);
  const imports = buildCompiledImports(result, { dateNow }) as unknown as WebAssembly.Imports;
  const instance = await WebAssembly.instantiate(new WebAssembly.Module(result.binary as BufferSource), imports);
  return wrapCompiledExports(result, instance) as Record<string, (...args: unknown[]) => unknown>;
}

describe.each(["standalone", "linear"] as const)("#9195 the embedder's clock on %s", (target) => {
  it("answers Date.now() and new Date()", async () => {
    let time = NOW;
    const { now, text, year } = await load(
      `export function now(): number { return Date.now(); }
      export function text(): string { return new Date().toISOString(); }
      export function year(): number { return new Date().getUTCFullYear(); }`,
      target,
      () => time,
    );
    expect(now!()).toBe(NOW);
    expect(text!()).toBe("2026-12-25T13:05:06.789Z");
    expect(year!()).toBe(2026);
    time += 1000.7;
    expect(now!()).toBe(NOW + 1000);
  });

  it("answers a program's start, which then runs where the module starts", async () => {
    const { started } = await load(
      `let at = 1;
      try { at = Date.now(); } catch { at = 2; }
      const label = "at " + at;
      export function started(): string { return label; }`,
      target,
    );
    expect(started!()).toBe(`at ${NOW}`);
  });

  it.each([
    "const day = new Date(0); export function f(): number { return day.getTime(); }",
    "let k = 0; function now() { return Date.now(); } if (k === 1) k = now(); export function f(): number { return k; }",
  ])("keeps a program closed that reads no clock: %s", async (source) => {
    const result = await build(source, target);
    expect(result.imports).toEqual([]);
    expect(WebAssembly.Module.imports(new WebAssembly.Module(result.binary as BufferSource))).toEqual([]);
  });

  it("names the capability a program needs", async () => {
    const result = await build("export function now(): number { return Date.now(); }", target);
    expect(result.capabilityRequirements).toMatchObject([{ id: "clock", selectedProviders: ["embedder"] }]);
    expect(() => buildCompiledImports(result)).toThrow(/requires deps\.dateNow/);
  });
});
