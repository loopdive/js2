// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9654) `console` is a property of the global object that a program may describe, replace and put back.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compileProject } from "../src/index.js";

/** What Redux calls: it warns where there is a console. */
const WARNING = `function warning() {
  if (typeof console !== "undefined" && typeof console.error === "function") {
    console.error("warned");
    return 1;
  }
  return 0;
}`;

async function compiled(body: string): Promise<Uint8Array> {
  const root = mkdtempSync(join(tmpdir(), "js2-9654-"));
  try {
    const entry = join(root, "main.mjs");
    writeFileSync(
      entry,
      `${body.includes("warning()") ? WARNING : ""}\n/** @returns {number} */ export function run() {\n${body}\n}`,
    );
    const result = await compileProject(entry, { allowJs: true, ir: true, target: "standalone", hostBridge: "off" });
    expect(result.success, JSON.stringify(result.errors.slice(0, 3))).toBe(true);
    return result.binary;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

async function run(body: string): Promise<number> {
  const module = await WebAssembly.compile((await compiled(body)) as BufferSource);
  const imports: WebAssembly.Imports = {};
  for (const { module: from, name } of WebAssembly.Module.imports(module)) (imports[from] ??= {})[name] = () => 0;
  const { exports } = await WebAssembly.instantiate(module, imports);
  return (exports.run as () => number)();
}

describe("#9654 console as a property of the global object", () => {
  it("has the descriptor that Node's has", async () => {
    expect(
      await run(`const { configurable, writable, enumerable } = Object.getOwnPropertyDescriptor(globalThis, "console");
return Number(configurable) + 2 * Number(writable) + 4 * Number(enumerable);`),
    ).toBe(3);
  }, 120_000);

  it.each(["{}", "undefined"])(
    "is replaced by %s and put back",
    async (value) => {
      expect(
        await run(`const real = globalThis.console;
Object.defineProperty(globalThis, "console", { value: ${value} });
const without = warning();
Object.defineProperty(globalThis, "console", { value: real });
return without * 10 + warning();`),
      ).toBe(1);
    },
    120_000,
  );

  it("is replaced by an assignment", async () => {
    expect(await run(`globalThis.console = undefined;\nreturn warning();`)).toBe(0);
  }, 120_000);

  it("is called through the global object beside a read by a computed name", async () => {
    expect(
      await run(`const name = ["Ma", "th"].join("");
const { console: held } = globalThis;
held.error("seen");
return Number(typeof globalThis[name] === "object");`),
    ).toBe(1);
  }, 120_000);

  it("brings no console output into a program that only asks for a method", async () => {
    const { byteLength } = await compiled(`return Number(typeof globalThis.console.log === "function");`);
    expect(byteLength).toBeLessThan(40_000);
  }, 120_000);
});
