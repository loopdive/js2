// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9226) Calls of `eval` whose callee is another function: the program assigns the name, or a `with` object holds it.
import { describe, expect, it } from "vitest";
import { preparedLines, prints } from "./helpers/prepared-print-agreement.js";

const COUNT = `function count(n) { "use strict"; return n === 0 ? "end" : eval(n - 1); }`;

describe("#9226 a replaced eval", () => {
  it.each<[string, string, string[]]>([
    [
      "the assigned function gets the arguments",
      `eval = function (a, b) { return a + "," + b; }; print(eval("1", 2));`,
      ["1,2"],
    ],
    [
      "each call asks what the callee is",
      `var own = eval; print(eval("1 + 1")); eval = function () { return "other"; };
       print(eval("1 + 1")); print((0, eval)("2")); eval = own; print(eval("4"));`,
      ["2", "other", "other", "4"],
    ],
    ["a value that is no function", `eval = 3; try { eval("1"); } catch (e) { print(e.name); }`, ["TypeError"]],
    [
      "a lexical `eval` of the script is no replaced global",
      `let eval = function (value) { return "own " + value; }; print((0, eval)("1"));`,
      ["own 1"],
    ],
    ["a tail call of the assigned function", `${COUNT} eval = count; print(count(100000));`, ["end"]],
    [
      "a tail call of the function that a `with` object holds",
      `var count, scope = {}; with (scope) { count = ${COUNT.replace("function count", "function ")}; }
       scope.eval = count; print(count(100000)); print(eval("1 + 1"));`,
      ["end", "2"],
    ],
    [
      "a `with` object is the receiver, and hides any global function",
      `var scope = { parseFloat: function () { return this === scope; } };
       scope.eval = scope.parseFloat; with (scope) { print(eval("1")); print(parseFloat("1")); }`,
      ["true", "true"],
    ],
  ])("%s", { timeout: 60_000 }, (_title, source, lines) => prints(source, lines));

  it("ends the program at a text that the realm's eval gets in a `with` body", { timeout: 60_000 }, () =>
    expect(preparedLines(`with ({ a: 1 }) { print(eval("a")); }`)).rejects.toThrow(WebAssembly.RuntimeError),
  );
});
