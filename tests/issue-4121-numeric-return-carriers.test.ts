// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#4121) A linked implicit-any helper can return a proven number without
 * forcing unrelated string parameters back through the dynamic carrier.
 */
import { describe, expect, it } from "vitest";
import { compileMulti } from "../src/index.js";

async function build(packageSource: string, entrySource: string) {
  return compileMulti(
    {
      "package.js": packageSource,
      "entry.mjs": entrySource,
    },
    "entry.mjs",
    {
      allowJs: true,
      skipSemanticDiagnostics: true,
      target: "standalone",
    },
  );
}

async function instantiate(result: Awaited<ReturnType<typeof build>>) {
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
  const module = await WebAssembly.compile(result.binary!);
  expect(WebAssembly.Module.imports(module)).toEqual([]);
  const instance = await WebAssembly.instantiate(module, {});
  (instance.exports.__module_init as (() => void) | undefined)?.();
  return instance.exports;
}

describe("#4121 — binding-aware numeric return carriers", () => {
  it("hands a returned string on", async () => {
    const result = await build(
      `
        function identity(value, unusedNumber) { return value; }
        export function read() { return identity("ok", 1); }
      `,
      `
        import { read } from "./package.js";
        export function run() { return read() === "ok" ? 1 : 0; }
      `,
    );
    const exports = await instantiate(result);
    expect((exports.run as () => number)()).toBe(1);
  });

  it("answers undefined at the end of a function that may return a number", async () => {
    const result = await build(
      `
        function maybeNumber(unusedString, value, choose) {
          if (choose) return value;
        }
        export function read() { return maybeNumber("unused", 7, false); }
      `,
      `
        import { read } from "./package.js";
        export function run() { return read() === undefined ? 1 : 0; }
      `,
    );
    const exports = await instantiate(result);
    expect((exports.run as () => number)()).toBe(1);
  });

  it("answers true, not 1, from a comparison", async () => {
    const result = await build(
      `
        function same(left, right, unusedNumber) { return left === right; }
        export function read() { return same("a", "a", 1); }
      `,
      `
        import { read } from "./package.js";
        export function run() { return read() === true ? 1 : 0; }
      `,
    );
    const exports = await instantiate(result);
    expect((exports.run as () => number)()).toBe(1);
  });
});
