// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #6651 slice V11 — a writable [[Prototype]] on the builtin prototype objects
import { describe, expect, it } from "vitest";

import { js2Exports } from "./helpers/both-answers.js";

/** What the top-level program leaves in `__s`. */
async function runSloppy(source: string): Promise<string> {
  const exports = await js2Exports(`${source}\nexport function answer() { return __s; }`, {
    allowJs: true,
    skipSemanticDiagnostics: true,
  });
  return exports.answer!() as string;
}

describe("#6651 V11 builtin prototypes take a new [[Prototype]]", () => {
  // #8896 gap: a Proxy as the prototype of a built-in prototype is refused.
  it("routes primitive writes to a Proxy parent's set trap", { timeout: 600_000 }, async () => {
    const out = await runSloppy(`var n = 0, s = 0, b = 0, y = 0, spy;
spy = new Proxy({}, { set: function () { n += 1; return true; } });
Object.setPrototypeOf(Number.prototype, spy);
0..test262 = null;
spy = new Proxy({}, { set: function () { s += 1; return true; } });
Object.setPrototypeOf(String.prototype, spy);
''.test262 = null;
spy = new Proxy({}, { set: function () { b += 1; return true; } });
Object.setPrototypeOf(Boolean.prototype, spy);
true.test262 = null;
spy = new Proxy({}, { set: function () { y += 1; return true; } });
Object.setPrototypeOf(Symbol.prototype, spy);
Symbol().test262 = null;
let __s = "" + n + s + b + y;`);
    expect(out).toBe("1111");
  });
});

describe("#6651 V11 control — unchanged on both trees", () => {
  it("keeps an un-reparented wrapper prototype's members and writes", { timeout: 600_000 }, async () => {
    const out = await runSloppy(`Number.prototype.t = "np";
var o = { a: 1 };
Object.setPrototypeOf(o, { b: 2 });
let __s = (1).t + "|" + (2).toFixed(1) + "|" + o.b + "|" + String((0).x);`);
    expect(out).toBe("np|2.0|2|undefined");
  });
});
