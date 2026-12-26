// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #9461: a function that declares `var i` again for each loop holds numbers as plain numbers, like one with `let i`.
 */
import { describe, expect, it } from "vitest";
import { parseUserSource } from "../src/checker/parse-user-source.js";
import { ts } from "../src/ts-api.js";
import { describeVectorPrograms } from "./helpers/number-vector-programs.js";

/** The names `x`, `x$2`, … that the variable `x` of `source` has now, in order. */
function namesOfX(source: string, kind = ts.ScriptKind.JS): string {
  const names: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && /^x(\$\d+)?$/.test(node.text)) names.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(parseUserSource("a.js", source, ts.ScriptTarget.Latest, true, kind));
  return names.join(" ");
}
const inFunction = (body: string): string => namesOfX(`function f(o) { ${body} }`);

describe("#9461 the parts of a repeated variable", () => {
  it.each([
    ["loops", "for (var x = 0; x < 3; x++); for (var x = 5; x--; );", "x x x x$2 x$2"],
    ["for-in and for-of", "for (var x in o) o(x); for (var x of o) o(x);", "x x x$2 x$2"],
    ["declarations of one block", "var x = 1; o(x); var x = x + 1; o(x);", "x x x$2 x x$2"],
    ["blocks of their own", "if (o) { var x = 1; o(x); } else { var x = 2; o(x); }", "x x x$2 x$2"],
    ["a value of another variable", "var x = 1; var y = x; o(x); var x = 2; o(x);", "x x x x$2 x$2"],
    ["a nested part", "for (var x = 0; ; ) { for (var x = 1; ; ) o(x); } for (var x = 2; ; ) o(x);", "x x x x$2 x$2"],
    ["an inner function's own", "for (var x = 0; ; ); for (var x = 1; ; ) o((x) => x);", "x x$2 x x"],
  ])("get names of their own: %s", (_name, body, names) => {
    expect(inFunction(body)).toBe(names);
  });

  it.each([
    ["a use after the loops", "for (var x = 0; ; ); for (var x = 1; ; ); return x;"],
    ["a use in front", "o(x); for (var x = 0; ; ); for (var x = 1; ; );"],
    ["a use in the first value", "for (var x = x || 1; ; ); for (var x = 1; ; );"],
    ["a use in the object of a loop", "for (var x in x); for (var x = 1; ; );"],
    ["a default of an inner function", "for (var x = 0; ; ) o((y = x) => { var x = y; }); for (var x = 1; ; );"],
    ["the name of a function", "var x = () => 1; o(x.name); var x = () => 2; o(x.name);"],
    ["the name of a class stored later", "for (var x = 0; ; ); for (var x = 1; ; ) x = class {};"],
    ["the name of a default", "for (var x = 0; ; ); for (var x = 1; ; ) [x = function () {}] = o;"],
    ["a closure", "for (var x = 0; ; ) o(() => x); for (var x = 1; ; );"],
    ["the initializer of a field", "for (var x = 0; ; ) class A { a = x; } for (var x = 1; ; );"],
    ["the clauses of a switch", "switch (o) { case 1: var x = 1; o(x); case 2: var x = 2; o(x); }"],
    ["direct eval", "for (var x = 0; ; ); for (var x = 1; ; ) eval(o);"],
    ["a catch binding", "try {} catch (x) { var x = 1; o(x); } for (var x = 1; ; );"],
    ["a pattern", "for (var x = 0; ; ); for (var x = 1; ; ) { ({ x = 2 } = o); }"],
  ])("keep the one name: %s", (_name, body) => {
    expect(inFunction(body)).not.toContain("$");
  });

  it("keep the names of a parameter, of `arguments`, of a script and of what a module exports", () => {
    expect(namesOfX("function f(x) { for (var x = 0; ; ); for (var x = 1; ; ); }")).not.toContain("$");
    expect(namesOfX("for (var x = 0; ; ); for (var x = 1; ; );")).not.toContain("$");
    expect(namesOfX("export var x = 0; var x = 1;")).not.toContain("$");
    expect(namesOfX("for (var x = 0; ; ); for (var x = 1; ; ); export {};")).toBe("x x$2");
  });

  it("keep the name of a variable with declared types, which the checker compares", () => {
    const file = "export function f() { for (var x: number = 0; ; ); for (var x: number = 1; ; ); }";
    expect(namesOfX(file, ts.ScriptKind.TS)).toBe("x x");
    expect(namesOfX(file.replaceAll(": number", ""), ts.ScriptKind.TS)).toBe("x x$2");
  });

  it("keep the name of a member of an enum and of an element", () => {
    const loops = (use: string) => `export function f() { for (var x = 0; ; ); for (var x = 1; ; ) { ${use} } }`;
    expect(namesOfX(loops("enum E { x = 5, y = x }"), ts.ScriptKind.TS)).not.toContain("$");
    expect(namesOfX(loops("o(<x>1</x>);"), ts.ScriptKind.TSX)).not.toContain("$");
  });

  it("get a name no other variable has", () => {
    expect(inFunction("var x$2 = o; for (var x = 0; ; ); for (var x = x$2; ; );")).toBe("x$2 x x$3 x$2");
  });
});

const FILL = "const a = []; for (var i = 0; i < 9; i++) a.push(i * 7 % 5);";
const SUM = "var r = 0; for (var i = 0; i < a.length; i++) r = (r * 31 + a[i]) % 100003; return r;";

describeVectorPrograms(
  "#9461 loops that declare their counter again",
  {
    "a counter in three loops": `${FILL} for (var i = 0; i < 9; i++) a[i] = a[i] + 1; for (var i = 1; i < 9; i++) a[i] += a[i - 1]; ${SUM}`,
    "an array and a value that are declared twice": `var a = []; a.push(1); a.push(2); var a = []; a.push(3); var s = 0; s += a[0]; var s = "x"; return a.length + s.length;`,
    "a value in two loops": `${FILL} for (var i = 0; i < 9; i++) { var t = a[i] * 2; a[i] = t; } for (var i = 0; i < 9; i++) { var t = a[i] + 1; a[i] = t; } ${SUM}`,
  },
  {
    "a name of a number and then of a text": `${FILL} var t = a[1]; a[2] = t + 1; var t = "x" + t; const b = [t]; return b[0] === "x" + a[1] ? 1 : 2;`,
  },
);
