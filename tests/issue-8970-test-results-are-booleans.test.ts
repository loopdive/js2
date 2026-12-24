// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8970 — a comparison with `undefined` or `null`, of `typeof`, of strings, and `instanceof` answer a boolean that a
// program may keep: in an object, in an array, in a text.
import { describe, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const KEPT =
  "var o = { a }; var l = [a, !a]; return [typeof o.a, o.a, l.join(), String(a), `${a}`, a + 1, a === true].join();";
const TESTS: readonly (readonly [string, string])[] = [
  ["=== undefined", "v === undefined"],
  ["!== void 0", "v !== void 0"],
  ["=== null", "v === null"],
  ["typeof", 'typeof v === "string"'],
  ["a text", '"x" + v === "xk"'],
  ["instanceof a function", "v instanceof A"],
];

describe("#8970 a kept test result is a boolean", () => {
  it.each(TESTS)(
    "%s",
    async (_, test) => {
      const body = `function A() {} function f(v) { var a = ${test}; ${KEPT} }
var out = [undefined, null, "k", 1, new A()].map(function (v) { return f(v); }).join(";");`;
      await agreesWithNode(body, true, runnerOptions(), freshRealmOut);
    },
    300_000,
  );

  it("a yielded one", async () => {
    await agreesWithNode(`function* g(a) { yield a === "b"; yield a === undefined; } var out = [...g("b")].join();`);
  }, 120_000);
});
