// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { compileMulti, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";

// Enough uses for the program to share the two-argument slice dispatcher.
const subject = `
var Reader = function (n) { this.n = n; };
Reader.prototype.slice = function (x, y) { return this.n + x + y; };
/** @returns {number} */
export function run() {
  var r = new Reader(5);
  var sum = ${Array<string>(8).fill("r.slice(1, 0)").join(" + ")};
  var order = 0;
  Object.defineProperty(r, "slice", { get: function () {
    order = order * 10 + 1;
    return function (x) { order = order * 10 + 3; return this.n + x * 2; };
  } });
  sum += r.slice((order = order * 10 + 2, 4), 0);
  return sum + order + [10, 20, 30].slice(1, 2)[0];
}`;
const driver = `import { run } from "./subject.mjs"; export function test():number {return +run();}`;

it("guards the source method and calls the shared fallback with the evaluated operands exactly once", async () => {
  const js = await import("data:text/javascript;base64," + Buffer.from(subject).toString("base64"));
  for (const forcedMisses of [undefined, { every: 1, first: 0 }]) {
    const result = await compileMulti({ "subject.mjs": subject, "driver.ts": driver }, "driver.ts", {
      backend: "wasmgc",
      target: "standalone",
      deferTopLevelInit: true,
      optimize: false,
      sourceMap: false,
      allowJs: true,
      skipSemanticDiagnostics: true,
      wholeProgram: { kind: "prepared-program-required", version: 1 },
      forcedMisses,
    });
    if (!result.success) throw new Error(JSON.stringify(result.errors));
    expect(requiredPreparedEmission(result)?.target).toBe("standalone");
    const names = Buffer.from(result.binary).toString("latin1");
    expect(names).toContain("_call:2:slice");
    expect(/__guarded_method_\d+_2/.test(names)).toBe(!forcedMisses);
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(result.binary as BufferSource));
    (exports.__module_init as () => void)();
    expect((exports.test as () => number)()).toBe(js.run());
  }
}, 60_000);
