// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8849: a conversion calls a method that is a callable proxy (fixed by #8602).
import { expect, it } from "vitest";
import { runPreparedScript, TEST262_SCRIPT } from "./helpers/prepared-script-run.js";

it.each([
  `var o = { toString: new Proxy(function () { return "z"; }, {}) }; if ("" + o !== "z") throw 1;`,
  `var f = function () {}; f.toString = new Proxy(function () { return "z"; }, {}); if ("" + f !== "z") throw 1;`,
  `var o = { valueOf: new Proxy(new Proxy(function () { return 7; }, {}), {}) }; if (o * 2 !== 14) throw 1;`,
  `var o = { valueOf: new Proxy(function () { return 7; }, { apply: function () { return 9; } }) }; if (o * 2 !== 18) throw 1;`,
  `var o = { toString: new Proxy({}, {}), valueOf: function () { return 3; } }; if (String(o) !== "3") throw 1;`,
])(
  "answers as the engine: %s",
  async (source) => {
    expect(() => new Function(source)()).not.toThrow();
    expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT)).toBe("returned");
  },
  180000,
);
