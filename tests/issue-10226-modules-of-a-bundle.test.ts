// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10226) A bundle keeps each CommonJS module in a function with a `module` and `exports` of its own. The file of the
// bundle is no CommonJS module for that.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { rewriteCjsRequire } from "../src/node/commonjs/cjs-rewrite.js";
import { compileProject } from "../src/index.js";
import { stdoutOf } from "./helpers/prepared-stdout.js";

/** What esbuild makes of two files. */
const BUNDLE = `(() => {
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __commonJS = (cb, mod) => function __require() {
    return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
  };
  var require_a = __commonJS({
    "a.js"(exports, module) { module.exports = function (x) { return x + 1; }; }
  });
  var require_b = __commonJS({
    "b.js"(exports) { exports.f = function (x) { return x * 2; }; }
  });
  console.log(require_a()(1), require_b().f(4));
})();
`;

describe("#10226 — CommonJS modules inside one file", { timeout: 120_000 }, () => {
  it.each([
    ["a bundle", BUNDLE],
    ["a parameter", "(function (module) { module.exports = 1; })({});"],
    ["a variable", "{ let exports = {}; exports.a = 1; }"],
    ["the name of a function", "(function module() { module.exports = 1; })();"],
  ])("leaves %s as it is", (_, text) => {
    expect(rewriteCjsRequire(text)).toBe(text);
  });

  it("replaces only what the file itself exports", () => {
    const inner = "function f(module) { module.exports = 1; }";
    const text = rewriteCjsRequire(`${inner}\nif (f) module.exports = f; else module.exports = 2;`);
    expect(text).toContain(inner);
    expect(text).toContain("if (f) __cjs_default_export = f; else __cjs_default_export = 2;");
  });

  it.each([
    ["(function (exports) { exports.a = 1; })(exports);"],
    ["(function (module, exports) { module.exports = 1; })(module, module.exports);"],
    [
      "(function (make) { typeof exports === 'object' ? make(exports) : make({}); })(function (exports) { exports.a = 1; });",
    ],
    ["module.exports = (function (exports) { exports.a = 1; return exports; })(exports);"],
  ])("gives the file what it hands on: %s", (text) => {
    const written = rewriteCjsRequire(text);
    expect(written).toContain("const exports = __cjs_default_export;");
    expect(written).toContain("export { __cjs_default_export as default };");
  });

  const ASKING = `${BUNDLE}console.log(typeof exports, typeof module);`;
  it.each([
    ["a bundle", "standalone", BUNDLE, "2 8\n"],
    ["a bundle", "linear", BUNDLE, "2 8\n"],
    ["one that asks for a module around it", "standalone", ASKING, "2 8\nobject object\n"],
    ["one that asks for a module around it", "linear", ASKING, "2 8\nobject object\n"],
  ] as const)("runs %s as an entry file: %s", async (_, target, text, printed) => {
    const folder = mkdtempSync(join(tmpdir(), "js2-bundle-"));
    try {
      writeFileSync(join(folder, "bundle.js"), text);
      // An entry may export functions, so it is made an ES module, also where Node takes it for CommonJS.
      const result = await compileProject(join(folder, "bundle.js"), { ir: true, target });
      expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
      const { instance } = await WebAssembly.instantiate(result.binary as BufferSource);
      expect(stdoutOf(instance.exports)).toBe(printed);
    } finally {
      rmSync(folder, { recursive: true });
    }
  });
});
