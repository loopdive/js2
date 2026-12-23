// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8064) A proxy that reaches a realm body, or RegExpExec, as a value the body asks "is an object?": the program ends
// at the run-time abort, where it once took the proxy for no object and answered wrong.
import { afterAll, describe, it } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

afterAll(yieldToRpc);

const PROXY = "var p = new Proxy({ a: 1, value: 3, index: 3 }, {});";
const PROXY_EXEC = `${PROXY} var re = /x/; re.exec = function () { return p; };`;

/** [name, program, the abort site's reason where the IR has one: a realm body's own trap has none]. */
const ABORTS: readonly (readonly [string, string, string?])[] = [
  ["Object.create's descriptor map", `${PROXY} Object.create({}, { q: p });`],
  ["Object.defineProperties' descriptor map", `${PROXY} Object.defineProperties({}, { q: p });`],
  ["a generator function's prototype", `${PROXY} function* g() {} g.prototype = p; g();`],
  ["the receiver of get flags", `${PROXY} Object.getOwnPropertyDescriptor(RegExp.prototype, "flags").get.call(p);`],
  [
    "a value a JSON.parse reviver put into the holder",
    `${PROXY} JSON.parse('{"x":1,"y":2}', function (k, v) { if (k === "x") this.y = p; return v; });`,
  ],
  ["exec's answer in test", `${PROXY_EXEC} re.test("x");`, "RegExpExec with a Proxy as its result"],
  ["exec's answer in search", `${PROXY_EXEC} "x".search(re);`, "RegExpExec with a Proxy as its result"],
];

describe("#8064 a proxy where a realm body asks for an object", { timeout: 200_000 }, () => {
  for (const [name, program, reason] of ABORTS)
    it(`aborts: ${name}`, async () => {
      await abortsAtRunTime(program, runnerOptions(), reason);
    });

  it("still throws a TypeError for a value that is no object, in a program that holds a proxy", async () => {
    await agreesWithNode(
      `${PROXY}
      var out = "";
      function attempt(run) { try { run(); out += "returned|"; } catch (e) { out += e.name + "|"; } }
      attempt(function () { Object.create({}, { q: 1 }); });
      attempt(function () { Object.getOwnPropertyDescriptor(RegExp.prototype, "flags").get.call(1); });
      attempt(function () { var re = /x/; re.exec = function () { return 1; }; re.test("x"); });
      function* g() { yield 7; }
      g.prototype = 1;
      out += g().next().value + "|" + JSON.parse("[1,2]", function (k, v) { return v; }).length;`,
      true,
      runnerOptions(),
    );
  });
});
