// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#3765) A helper that several exports of a package share answers the same, whatever the unused ones pass to it.
 */
import { describe, expect, it } from "vitest";
import { compileMulti } from "../src/index.js";
import { wrapCompiledExports } from "../src/runtime.js";

const ENTRY = "entry.mjs";

function files(extraCall: string, recursive = false): Record<string, string> {
  const helper = recursive
    ? `
      function next(str, min, len, depth) {
        if (depth > 0) return next(str, min, len, depth - 1);
        var index = str.indexOf(";", min);
        return index === -1 ? len : index;
      }
    `
    : `
      function next(str, min, len) {
        var index = str.indexOf(";", min);
        return index === -1 ? len : index;
      }
    `;
  const depthArg = recursive ? ", 0" : "";
  return {
    "package.js": `
      ${helper}
      export function parse(str) {
        var len = str.length;
        return next(str, 0, len${depthArg});
      }
      ${extraCall}
    `,
    [ENTRY]: `
      import { parse } from "./package.js";
      /** @param {number} seed */
      export function run(seed) {
        var header = "a=" + seed + "; b=2";
        return parse(header);
      }
    `,
  };
}

async function build(sources: Record<string, string>) {
  return compileMulti(sources, ENTRY, { allowJs: true, skipSemanticDiagnostics: true });
}

async function instantiate(result: Awaited<ReturnType<typeof build>>) {
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
  const module = await WebAssembly.compile(result.binary!);
  expect(WebAssembly.Module.imports(module)).toEqual([]);
  return { exports: wrapCompiledExports(result, await WebAssembly.instantiate(module, {})) };
}

describe("#3765 — linked implicit-any helper carriers", () => {
  it("answers beside an unused export that passes unknown values", async () => {
    const result = await build(
      files(`
        export function unused(dynamic) {
          return next(dynamic, dynamic, dynamic);
        }
      `),
    );
    const { exports } = await instantiate(result);
    expect(exports.run!(3751)).toBe(6);
  });

  it("answers beside a call that passes a number for the string", async () => {
    const result = await build(
      files(`
        export function numberSite() {
          return next(42, 0, 2);
        }
      `),
    );
    const { exports } = await instantiate(result);
    expect(exports.run!(3751)).toBe(6);
  });

  it("answers with a recursive helper", async () => {
    const result = await build(
      files(
        `
          export function unused(dynamic) {
            return next(dynamic, dynamic, dynamic, 1);
          }
        `,
        true,
      ),
    );
    const { exports } = await instantiate(result);
    expect(exports.run!(3751)).toBe(6);
  });
});
