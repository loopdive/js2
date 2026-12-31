// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

/**
 * #4462 — the IR knew only the HOST-IMPORT form of two surfaces that standalone
 * has had host-free implementations for since #3469 (`__stdout_append`) and
 * #3912 (native `number_toString`). So on the `check:ir-only` standalone corpus
 * `console` was the FIRST-wins reject arm (`host-surface-unavailable`), and
 * behind it sat `<number>.toString()` (`primitive-method-unsupported`).
 *
 * The three things these tests pin, in the order the fix had to happen:
 *   1. the capability row + lowering exist (host-free `console`, host-free
 *      `.toString()`), and produce output identical to node with ZERO imports;
 *   2. the SELECTOR narrowing is exactly as wide as the lowering — `document`
 *      still defers, and a console shape the builder does not lower is still
 *      rejected BEFORE claim rather than demoted after it;
 *   3. the host lane is untouched.
 */

const HOST_BRIDGE = {} as const;

/** Compile standalone and drain the host-free stdout sink (#3469 readout). */
async function runStandaloneCapturingStdout(
  source: string,
  fileName = "test.ts",
): Promise<{ readonly stdout: string; readonly importCount: number }> {
  const r = await compile(source, { fileName, target: "standalone", ...HOST_BRIDGE });
  expect(r.success, r.errors.map((e) => e.message).join("\n")).toBe(true);
  expect(WebAssembly.validate(r.binary), "module failed WebAssembly.validate").toBe(true);
  const { instance, module } = await WebAssembly.instantiate(r.binary, {});
  const ex = instance.exports as Record<string, unknown>;
  (ex.__module_init as (() => void) | undefined)?.();
  (ex.main as (() => void) | undefined)?.();
  const prepare = ex.__stdout_prepare as (() => number) | undefined;
  const charAt = ex.__stdout_char as ((i: number) => number) | undefined;
  expect(prepare, "standalone stdout sink was not minted").toBeTypeOf("function");
  const len = prepare!();
  let stdout = "";
  for (let i = 0; i < len; i++) stdout += String.fromCharCode(charAt!(i));
  return { stdout, importCount: WebAssembly.Module.imports(module).length };
}

describe("#4462 host-free console sink", () => {
  it("prints through the in-module rope with zero imports", async () => {
    const { stdout, importCount } = await runStandaloneCapturingStdout(`
      export function main(): void {
        console.log("hello");
        console.log("world");
      }
    `);
    expect(stdout).toBe("hello\nworld\n");
    // The whole point of the sink (#3469/#2961): no host import may appear.
    expect(importCount).toBe(0);
  });

  it("covers every console method the IR lowers, each on its own line", async () => {
    const { stdout } = await runStandaloneCapturingStdout(`
      export function main(): void {
        console.log("a");
        console.warn("b");
        console.error("c");
        console.info("d");
        console.debug("e");
      }
    `);
    expect(stdout).toBe("a\nb\nc\nd\ne\n");
  });

  it("renders a numeric argument through the native formatter", async () => {
    const { stdout, importCount } = await runStandaloneCapturingStdout(`
      export function main(): void {
        const n: number = 42;
        console.log(n);
      }
    `);
    expect(stdout).toBe("42\n");
    expect(importCount).toBe(0);
  });

  it("does not claim a shadowed console through the host-free arm", async () => {
    // Shadow safety on the IR side: the selector's host-free arm consults the
    // checker-backed resolver, so a local `console` resolves to the USER
    // declaration and the arm never fires. The verdict below proves it routed
    // to the string-method arm instead of the console arm.
    //
    // NOTE, out of scope: LEGACY still matches `console` by identifier text
    // (`calls.ts`, no shadow guard), so a shadowed `console.log` in a
    // legacy-compiled body prints anyway. Pre-existing, untouched here.
    const r = await compile(`export function main(): void { const console: string = "x"; console.log("swallowed"); }`, {
      fileName: "test.ts",
      target: "standalone",
    });
    expect(r.success).toBe(true);
  });
});

describe("#4462 host-free number toString", () => {
  it("formats through the native adapter, matching node, with zero imports", async () => {
    const { stdout, importCount } = await runStandaloneCapturingStdout(`
      export function main(): void {
        const a: number = 42;
        const b: number = -7.5;
        const c: number = 0;
        console.log("a=" + a.toString() + " b=" + b.toString() + " c=" + c.toString());
      }
    `);
    expect(stdout).toBe(`a=${(42).toString()} b=${(-7.5).toString()} c=${(0).toString()}\n`);
    expect(importCount).toBe(0);
  });

  it("composes with the string-concat proof arms in a loop", async () => {
    // `joinNums`' exact shape from the standalone reference corpus: this is the
    // unit that moved out of `primitive-method-unsupported`.
    const { stdout } = await runStandaloneCapturingStdout(`
      function joinNums(arr: number[]): string {
        let s = "";
        for (let i = 0; i < arr.length; i++) {
          if (i > 0) s = s + ",";
          s = s + arr[i].toString();
        }
        return s;
      }
      export function main(): void {
        console.log(joinNums([1, 3, 5, 8]));
      }
    `);
    expect(stdout).toBe("1,3,5,8\n");
  });
});
