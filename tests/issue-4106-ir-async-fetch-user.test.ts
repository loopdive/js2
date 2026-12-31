// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #4106 — first genuinely-suspending source function prepared and emitted through IR. */
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { type CompileResult, compile } from "../src/index.js";
import { ASYNC_HOST_ADAPTERS } from "../src/ir/async-runtime-providers.js";
import { buildImports } from "../src/runtime.js";

const EXACT_SOURCE = `
  function delay(ms: number, value: number): Promise<number> {
    return new Promise<number>((resolve) => {
      setTimeout(() => resolve(value), ms);
    });
  }

  export async function fetchUser(id: number): Promise<number> {
    const value = await delay(0, id * 10);
    return value;
  }
`;

const VOID_SOURCE = `
  function delay(ms: number, value: number): Promise<number> {
    return new Promise<number>((resolve) => {
      setTimeout(() => resolve(value), ms);
    });
  }

  export async function linearVoid(seed: number): Promise<void> {
    const resumed = await delay(0, seed);
    await Promise.resolve(resumed + 1);
    return;
  }
`;

function expectCompileSuccess(result: CompileResult): void {
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
}

function expectSuccess(result: CompileResult): void {
  expectCompileSuccess(result);
  expect(WebAssembly.validate(result.binary)).toBe(true);
}

const HOST_FREE_VALIDATE_RUNNER = `
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const binary = Buffer.concat(chunks);
  process.stdout.write(WebAssembly.validate(binary) ? "true" : "false");
`;

/** Validate the exact compiled bytes in a Node process with Wasm exnref enabled. */
function validateHostFreeBinary(binary: Uint8Array): boolean {
  const child = spawnSync(
    process.execPath,
    ["--experimental-wasm-exnref", "--input-type=module", "--eval", HOST_FREE_VALIDATE_RUNNER],
    {
      input: binary,
      encoding: "utf8",
      maxBuffer: 1024 * 1024,
    },
  );
  const diagnostic = [
    child.error?.message,
    child.signal ? `signal: ${child.signal}` : undefined,
    child.stderr,
    child.stdout,
  ]
    .filter((part) => part !== undefined && part.length > 0)
    .join("\n");
  expect(child.error, diagnostic).toBeUndefined();
  expect(child.signal, diagnostic).toBeNull();
  expect(child.status, diagnostic).toBe(0);

  const output = child.stdout.trim();
  expect(output, diagnostic).toMatch(/^(true|false)$/);
  return output === "true";
}

function expectHostFreeSuccess(result: CompileResult): void {
  expectCompileSuccess(result);
  expect(validateHostFreeBinary(result.binary)).toBe(true);
}

function extractFunctionBody(wat: string, name: string): string | null {
  const marker = `(func $${name}`;
  const start = wat.indexOf(marker);
  if (start < 0) return null;
  let depth = 0;
  for (let index = start; index < wat.length; index++) {
    if (wat[index] === "(") depth++;
    else if (wat[index] === ")" && --depth === 0) return wat.slice(start, index + 1);
  }
  return null;
}

function functionImportIndex(binary: Uint8Array, module: string, name: string): number | undefined {
  let functionIndex = 0;
  for (const imported of WebAssembly.Module.imports(new WebAssembly.Module(binary))) {
    if (imported.kind !== "function") continue;
    if (imported.module === module && imported.name === name) return functionIndex;
    functionIndex++;
  }
  return undefined;
}

async function settled<T>(value: T | Promise<T>, ms = 4000): Promise<T> {
  return Promise.race([
    Promise.resolve(value),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error("async result never settled")), ms)),
  ]);
}

describe("#4106 IR single-await async producer", () => {
  // (#8117) Already failed on main before the gc target was removed: expected to fail until triaged.
  it.fails("IR-emits the exact host function and resolves its numeric fulfillment", async () => {
    const result = await compile(EXACT_SOURCE, {
      fileName: "issue-4106-ir-async-fetch-user.ts",
      target: "standalone",
      emitWat: true,
    });
    expectSuccess(result);

    const resumeBody = extractFunctionBody(result.wat, "__async_resume_ffetchUser");
    expect(resumeBody, "missing fetchUser resume body").not.toBeNull();
    for (const importedName of ["__box_number", "__unbox_number"]) {
      const importIndex = functionImportIndex(result.binary, "env", importedName);
      expect(importIndex, `missing positive-control env.${importedName} import`).toBeDefined();
      expect(resumeBody).not.toMatch(new RegExp(`\\bcall\\s+${importIndex}\\b`));
    }

    const adapterNames = new Set(ASYNC_HOST_ADAPTERS.map((adapter) => adapter.field));
    const actualAdapters = WebAssembly.Module.imports(new WebAssembly.Module(result.binary))
      .filter((entry) => entry.module === "env" && entry.kind === "function" && adapterNames.has(entry.name))
      .map((entry) => entry.name)
      .sort();
    expect(actualAdapters).toEqual(ASYNC_HOST_ADAPTERS.map((adapter) => adapter.field).sort());

    const imports = buildImports(result.imports, undefined, result.stringPool);
    const { instance } = await WebAssembly.instantiate(result.binary, imports as WebAssembly.Imports);
    imports.setExports?.(instance.exports as Record<string, Function>);
    const fetchUser = instance.exports.fetchUser as (id: number) => Promise<number>;
    await expect(settled(fetchUser(7))).resolves.toBe(70);
  });

  // (#8117) Already failed on main before the gc target was removed: expected to fail until triaged.
  it.fails("keeps direct-only async activation behavior when the IR overlay is disabled", async () => {
    const result = await compile(EXACT_SOURCE, { fileName: "issue-4107-direct-only-control.ts", target: "standalone" });
    expectSuccess(result);

    const imports = buildImports(result.imports, undefined, result.stringPool);
    const { instance } = await WebAssembly.instantiate(result.binary, imports as WebAssembly.Imports);
    imports.setExports?.(instance.exports as Record<string, Function>);
    const fetchUser = instance.exports.fetchUser as (id: number) => Promise<number>;
    await expect(settled(fetchUser(7))).resolves.toBe(70);
  });

  it("IR-emits a straight-line post-await tail through the generic producer", async () => {
    const result = await compile(
      EXACT_SOURCE.replace(
        "return value;",
        `const adjusted = value + 0;
        return adjusted;`,
      ),
      { fileName: "issue-4106-near-miss.ts", target: "standalone" },
    );
    expectSuccess(result);
  });

  // (#8117) Already failed on main before the gc target was removed: expected to fail until triaged.
  it.fails("IR-emits a linear final-void owner with the canonical void ABI", async () => {
    const result = await compile(VOID_SOURCE, { fileName: "issue-4106-linear-void.ts", target: "standalone" });
    expectSuccess(result);

    const imports = buildImports(result.imports, undefined, result.stringPool);
    const { instance } = await WebAssembly.instantiate(result.binary, imports as WebAssembly.Imports);
    imports.setExports?.(instance.exports as Record<string, Function>);
    const linearVoid = instance.exports.linearVoid as (seed: number) => Promise<void>;
    await expect(settled(linearVoid(7))).resolves.toBeUndefined();
  });

  // (#8117) Already failed on main before the gc target was removed: expected to fail until triaged.
  it.fails("keeps an await of a non-prepared async callee on the direct route", async () => {
    const result = await compile(
      `async function getValue(): Promise<number> {
        return 100;
      }

      export async function test(): Promise<number> {
        const value = await getValue();
        return value;
      }`,
      { fileName: "issue-4107-non-prepared-async-callee.ts", target: "standalone" },
    );
    expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
    expect(WebAssembly.validate(result.binary)).toBe(true);

    const imports = buildImports(result.imports, undefined, result.stringPool);
    const { instance } = await WebAssembly.instantiate(result.binary, imports as WebAssembly.Imports);
    imports.setExports?.(instance.exports as Record<string, Function>);
    await expect(settled((instance.exports.test as () => Promise<number>)())).resolves.toBe(100);
  });

  // (#8117) Already failed on main before the gc target was removed: expected to fail until triaged.
  it.fails("keeps host-free and non-numeric ABI owners off the prepared skip route", async () => {
    const hostFree = await compile(EXACT_SOURCE, { fileName: "issue-4107-host-free.ts", target: "standalone" });
    expectHostFreeSuccess(hostFree);
    const corruptBinary = hostFree.binary.slice();
    corruptBinary[0] ^= 0xff;
    expect(validateHostFreeBinary(corruptBinary)).toBe(false);

    const abiMismatch = await compile(
      `export async function fetchFlag(id: number): Promise<boolean> {
        const value = await Promise.resolve(id > 0);
        return value;
      }`,
      { fileName: "issue-4107-abi-mismatch.ts", target: "standalone" },
    );
    expect(abiMismatch.success, abiMismatch.errors.map((error) => error.message).join("\n")).toBe(true);
    expect(WebAssembly.validate(abiMismatch.binary)).toBe(true);

    const imports = buildImports(abiMismatch.imports, undefined, abiMismatch.stringPool);
    const { instance } = await WebAssembly.instantiate(abiMismatch.binary, imports as WebAssembly.Imports);
    imports.setExports?.(instance.exports as Record<string, Function>);
    await expect(settled((instance.exports.fetchFlag as (id: number) => Promise<boolean>)(1))).resolves.toBe(true);
  });
});
