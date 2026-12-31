// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #10736: where the global `eval` can be replaced, the compiler writes a test of the callee into each caller of `eval`,
 * and reads the realm's function at the start of the program. That is no code which runs there.
 */
import { describe, expect, it } from "vitest";
import { functionsWithDynamicCode } from "../src/ir/analysis/object-flow/dynamic-code.js";
import { BUILT_IN_EVAL, BUILT_IN_EVAL_CAPTURE } from "../src/ir/eval/captured-eval.js";
import { ts } from "../src/ts-api.js";
import { checkScript } from "./helpers/sealed-programs.js";

/** As in Octane's EarleyBoyer: `set` can store anything in the global object, and `make` runs a text that it puts together. */
const program = (use: string): string => `
function P(x) { this.x = x; }
P.prototype.next = function () { return new P(this.x + 1); };
function set(key, value) { return this[key] = value; }
function make(c) { var text = "new c("; for (var i = 1; i < arguments.length; i++) text += "arguments[" + i + "]"; return eval(text + ")"); }
var last = new P(0);
function test() {
  var p = new P(1), out = [];
  for (var i = 0; i < 3; i++) p = p.next();
  ${use}
  return out.join() + p.x + last.x;
}`;

/** The names of the functions that hold all dynamic code of the script; undefined where some runs with it. */
function holders(rest: string): readonly (string | undefined)[] | undefined {
  const text = BUILT_IN_EVAL_CAPTURE + rest;
  const source = ts.createSourceFile("a.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  return functionsWithDynamicCode([source], true)?.map(({ name }) => name?.getText());
}

describe("#10736 the captured `eval`", () => {
  it("leaves the layouts where the function that calls `eval` never runs", () => checkScript(program(""), ["P"]));
  it.each([
    "last = make(P, 5);",
    "[P].map((c) => make(c, 5));",
    "last = ({ get made() { return make(P, 5); } }).made;",
  ])("counts where it runs: %s", (use) => checkScript(program(use), []));

  it("is dynamic code where the program calls it", () => {
    expect(
      holders(`function f(e) { return e === ${BUILT_IN_EVAL}; } function g(t) { return ${BUILT_IN_EVAL}(t); }`),
    ).toEqual(["g"]);
    expect(holders(`function g(t) { return eval(t); } ${BUILT_IN_EVAL}("x");`)).toBe(undefined);
    expect(holders(`function g(t) { return eval(t); } const e = ${BUILT_IN_EVAL};`)).toBe(undefined);
  });
});
