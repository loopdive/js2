// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it("reads the indexed arguments of a builtin function with its real length and strict receiver", async () => {
  await agreesWithNode(
    `
function inspect(x) { "use strict"; return typeof this + ":" + arguments.length + ":" + typeof x; }
var out = inspect.apply("", Array) + "|" + inspect.apply(false, Array) + "|" + inspect.apply(1, Array);
`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);

it("consults live entries before inherited indices and resumes inheritance after deletion", async () => {
  await agreesWithNode(
    `
var log = "";
function read(x) { return x; }
Object.defineProperty(Function.prototype, "0", {
  get: function () { log += this === Array ? "A" : "?"; return 7; }, configurable: true
});
function exercise(C) {
var result = "" + read.apply(null, C);
Object.defineProperty(C, "0", { value: 8, configurable: true });
result += read.apply(null, C);
delete C[0];
return result + read.apply(null, C) + ":" + log;
}
var out = exercise(Array);
`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);
