// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9200 — valid syntax TypeScript's parser misreads, in functions too, and `eval` and `arguments` as pattern targets.
import { expect, it } from "vitest";
import { parseMisreadSyntax } from "../src/checker/misread-syntax.js";
import { ts } from "../src/ts-api.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (source: string) =>
  agreesWithNode(`var out = [];\n${source}\nout = out.join(" ");`, true, runnerOptions());

it("reads a `let` that ends its statement before a line break, and leaves the text of its function", async () => {
  await agrees(`
    var let = 1;
    function f(on) {
      if (on) let // the name
      { out.push("block"); }
      for (var i = 0; i < 2; i++) let
      i = 5;
      a: let
      {}
      return i;
    }
    out.push(f(true), f(false), String(f).indexOf("if (on) let // the name") > 0);
  `);
}, 600_000);

it("reads an \`in\` inside the brackets of a loop's head", async () => {
  await agrees(`
    function f() {
      var x, y;
      for ([x = "a" in { a: 1 }, y = "b" in { a: 1 }] of [[], [3]]) out.push(x, y);
      for (var [z = "a" in { a: 1 }] of [[]]) out.push(z);
      for (var i = ["a" in { a: 1 }][0]; i; i = false) out.push(i);
    }
    f();
    out.push(String(f).indexOf('[x = "a" in { a: 1 }, y = "b" in { a: 1 }]') > 0);
  `);
}, 600_000);

it("keeps what is no valid program an error", () => {
  const errors = (text: string) => {
    const source = parseMisreadSyntax("a.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    expect(source.text).toBe(text);
    return (source as unknown as { parseDiagnostics: readonly ts.Diagnostic[] }).parseDiagnostics.length;
  };
  expect(errors(`for (x = "a" in o of y) ;`)).toBeGreaterThan(0);
  expect(errors(`for ([x = "a" in] of y) ;`)).toBeGreaterThan(0);
  expect(errors(`[a in b, c in d];`)).toBe(0);
  const declaration = parseMisreadSyntax("a.js", `let\n{ a } = b; "use strict";`, ts.ScriptTarget.Latest, true);
  expect(ts.isVariableStatement(declaration.statements[0]!)).toBe(true);
});

it("stores into \`arguments\` and a script's \`eval\` from patterns and loop heads", async () => {
  await agrees(`
    let eval;
    function store() { ({ eval } = { eval: 1 }); out.push(eval); for ({ eval } of [{ eval: 2 }]) out.push(eval); }
    store();
    function pattern(a) { [arguments] = [[a, 9]]; a = 7; return arguments.join(); }
    function rest() { [...arguments] = [1, 2]; return arguments.length; }
    function keyed(a) { var o = arguments; ({ x: arguments } = { x: o[0] }); return arguments + o.length; }
    function defaulted() { ({ arguments = 4 } = {}); return arguments; }
    function ofHead(a) { for (arguments of [1, 2]); return arguments + a; }
    function inHead() { for (arguments in { k: 1 }); return arguments; }
    function* suspended() { yield 1; [arguments] = [arguments[0] + 1]; yield arguments; }
    var steps = suspended(3); steps.next();
    out.push(pattern(3), rest(5), keyed(3, 4), defaulted(1), ofHead(3), inHead(3), steps.next().value);
  `);
}, 600_000);
