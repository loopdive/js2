// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it("dispatches the saved Array identity with the actual argument count", async () => {
  await agreesWithNode(
    `
function id(x) { return x; }
var A = id(Array);
var empty = A();
var holes = A.call(undefined, 3);
var single = A.bind(null)(undefined);
var text = A.apply(null, ["3"]);
var many = A.bind(null, 4, 5)(6, 7, 8, 9);
var created = new A(2, 1);
var out = "" + empty.length + holes.length + (0 in holes) + single.length + (0 in single)
 + text.length + text[0] + many.length + many.join(",") + created.join(",");
try { A.bind(null)(1.5); } catch (e) { out += e instanceof RangeError; }
function other(x) { return x + 1; }
A = other;
out += A(8);
`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);

it("defines own elements without calling an inherited setter", async () => {
  await agreesWithNode(
    `
var calls = 0;
Object.defineProperty(Array.prototype, "0", {
  set: function () { calls++; }, configurable: true
});
var C = Array.bind(null, "a");
var a = C("b");
var out = "" + calls + a.length + a[0] + a[1];
`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);
