// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10738: `evaluateStart` runs top-level code while compiling that the usual limits leave at run time. */
import { describe, expect, it } from "vitest";
import { compile, type CompileOptions } from "../src/index.js";
import { startsAtRunTime } from "./helpers/evaluated-startup.js";

const DIVISIONS = Array.from({ length: 12 }, (_, k) => `s = (s + ${k}) / (s + 3.7);`).join("");
const LARGE = {
  "many objects": `const all = []; for (let i = 0; i < 40000; i++) all.push({ i, before: all[i - 1] });
    export function run() { all[39998].i++; return all[39999].before.i + all.length; }`,
  "a long text": `let a = "abcdefgh".repeat(25000);
    export function run() { a += "!"; return a.length * 100 + a.charCodeAt(199999); }`,
  "much work": `const o = { s: 1 };
    function f(n) { let s = 1.5; for (let i = 0; i < n; i++) { ${DIVISIONS} } return s; }
    o.s = f(2e7);
    export function run() { return o.s; }`,
};
const STAYS = "The top-level code still runs at each start";

const build = (source: string, options: CompileOptions) =>
  compile(source, { ir: true, fileName: "a.js", emitWat: false, ...options });
const runOf = (binary: Uint8Array) =>
  new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource)).exports.run as () => number;

describe.each(["standalone", "linear"] as const)("#10738 evaluateStart, %s", (target) => {
  it.each(Object.entries(LARGE))("keeps %s", async (_, source) => {
    const { binary, success, errors, startedWhileCompiling } = await build(source, { target, evaluateStart: true });
    expect({ success, errors, startedWhileCompiling }).toEqual({
      success: true,
      errors: [],
      startedWhileCompiling: true,
    });
    expect(startsAtRunTime(binary)).toBe(false);
    const inNode = new Function(`"use strict"; ${source.replace("export ", "")}\nreturn run;`)() as () => number;
    const run = runOf(binary);
    for (let call = 0; call < 3; call++) expect(run()).toBe(inNode());
  });

  it("says that code which throws stays", async () => {
    const source = `export function run() { return 1; } if (run()) throw new Error("no");`;
    const { success, errors, startedWhileCompiling } = await build(source, { target, evaluateStart: true });
    expect(success).toBe(true);
    expect(startedWhileCompiling).toBe(false);
    expect(errors.map(({ message, severity }) => [message.startsWith(STAYS), severity])).toEqual([[true, "warning"]]);
  });

  it("says nothing of a program without top-level code", async () => {
    const { errors } = await build("export function run() { return 1; }", { target, evaluateStart: true });
    expect(errors).toEqual([]);
  });
});
