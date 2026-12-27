// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9867 — a function's own `module`, `exports` or `require` is not the file's: a bundle hands each CommonJS package an
// object under these names, and a package that exports a function replaces `module.exports`.
import { expect, it } from "vitest";
import { runOnIrPath } from "./helpers/ir-path-program.js";

const LOAD = "function load(body) { var mod = { exports: {} }; body(mod, mod.exports); return mod.exports; }\n";
const PROGRAMS: readonly (readonly [what: string, source: string, printed: string])[] = [
  [
    "a function replaces the exports",
    LOAD + "var f = load(function (module) { module.exports = function (v) { return v + 1; }; }); console.log(f(2));",
    "3",
  ],
  [
    "a member of the replaced exports",
    LOAD +
      "var f = load(function (module, exports) { module.exports = parse; module.exports.twice = function (v) { return 2 * v; }; exports.lost = 1; function parse(v) { return +v; } }); console.log(f('4') + f.twice(3), f.lost);",
    "10 undefined",
  ],
  [
    "a package that requires another",
    "var files = { a: function (module, exports, require) { var b = require('b'); module.exports = function (v) { return b.one + v; }; }, b: function (module, exports) { exports.one = 1; } };\n" +
      "function load(name) { var module = { exports: {} }; files[name](module, module.exports, load); return module.exports; }\n" +
      "console.log(load('a')(41));",
    "42",
  ],
  [
    "a UMD wrapper that hands the file's `exports` on",
    "(function (root, factory) { typeof exports === 'object' && typeof module !== 'undefined' ? factory(exports) : factory(root.lib = {}); })(this, function (exports) { exports.add = function (a, b) { return a + b; }; console.log(exports.add(1, 2)); });",
    "3",
  ],
];

for (const [what, source, printed] of PROGRAMS)
  it.concurrent(
    what,
    async () => expect(await runOnIrPath(source)).toEqual({ printed: `${printed}\n`, errors: [] }),
    300_000,
  );
