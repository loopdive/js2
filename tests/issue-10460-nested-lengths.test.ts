// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { expected, runProgram } from "./helpers/prepared-program-answers.js";

const render = `
function render(x) {
  var text = "", i, part;
  if (typeof x === "string" || typeof x === "number") text += x;
  else if (typeof x === "object") {
    if (Array.isArray(x)) {
      var n = x.length;
      for (i = 0; i < n; i++) x[i] && (part = render(x[i])) && (text && (text += "|"), text += part);
    } else for (part in x) x[part] && (text && (text += " "), text += part);
  }
  return text;
}
`;
const join = `
function join() {
  var x, piece, i = 0, text = "", n = arguments.length;
  for (; i < n; i++) (x = arguments[i]) && (piece = render(x)) && (text && (text += " / "), text += piece);
  return text;
}
`;

const sample = 'return join(["𝕊", 0, ["a", 26]], [], false, {α:1, b:0}, "x", 123).length;';
describe.each(["standalone", "linear"] as const)("nested length demand on %s", (target) => {
  async function check(body: string, projected: boolean, helpers = render + join, prefer?: "compact") {
    const source = helpers + "export function run(){" + body + "}";
    const program = typedEntryProgram(source, [{ name: "run", arity: 0 }]);
    const { values, binary } = await runProgram(program, ["run"], { target, prefer, preserveNames: true });
    expect(values).toEqual([expected(source)]);
    expect(binary.includes("render$length")).toBe(projected);
  }
  it("counts UTF-16, empty results and separators through dispatch", () => check(sample, true), 60000);
  it(
    "keeps the text result available for another call",
    () => check('const n = join([], "𝕊", 12).length; return n + (join(["a",2], 3) === "a|2 / 3" ? 100 : 0);', true),
    60000,
  );
  it(
    "observes repeated reads and skips conversion of false entries",
    () =>
      check(
        `
      let count = 0;
      const x = [0,1];
      Object.defineProperty(x, 0, {get(){ return ++count === 1 ? "yes" : "𝕊" }});
      return join(x,{},[],false,4).length + count*100;`,
        true,
      ),
    60000,
  );
  it(
    "stops at a throwing getter",
    () =>
      check(
        `
      let count = 0;
      const x = {get a(){count++;throw new Error("stop")}};
      const y = {get b(){count+=10;return 1}};
      try { return join("a",x,y).length; } catch(e) { return count; }`,
        true,
      ),
    60000,
  );
  it(
    "retains a piece read for its contents",
    () => check(sample, false, render + join.replace("text += piece", 'text += piece === "123" ? "n" : piece')),
    60000,
  );
  it(
    "keeps a replacement between assignment and append",
    () => check(sample, false, render + join.replace("text += piece", 'piece = "replace", text += piece')),
    60000,
  );
  it(
    "keeps an additional read of the saved text",
    () =>
      check(
        sample.replace(".length;", '.length + (seen === "123" ? 100 : 0);'),
        false,
        'let seen = "";' + render + join.replace("text += piece", "seen = piece, text += piece"),
      ),
    60000,
  );
  it(
    "declines a helper with another return path",
    () => check(sample, false, render.replace("var text", 'if (x === 123) return "a"; var text') + join),
    60000,
  );
  it("avoids copies under the size preference", () => check(sample, false, render + join, "compact"), 60000);
});
