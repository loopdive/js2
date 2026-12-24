// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7354 slice T — `typeof` of a standard global on the Prepared path. A global the language defines but this path does
// not provide yet (`Iterator`, once `parseInt`, `Math`, …) answered "undefined" (node: "object" / "function"): the rule took
// every lib global for an absent one. Now only a name nothing declares — neither the program nor the standard
// library — is absent; a standard global's `typeof` refuses by name (the abort body inside a function), the values
// `undefined` / `NaN` / `Infinity` and a program's own binding of a standard name give node's answer.
import { describe, expect, it } from "vitest";
import { abortBodies, agreesWithNode, refusal } from "./helpers/prepared-node-agreement.js";

describe("#7354 T — typeof of a standard global", () => {
  it("refuses typeof of an unprovided standard global by name at top level", async () => {
    expect(await refusal("var t = typeof Iterator;\n")).toContain(
      'identifier "Iterator" is not in scope in <module-init>',
    );
  });

  it("aborts a function that takes typeof of an unprovided standard global", async () => {
    expect(await abortBodies('function f() { return typeof Iterator === "undefined"; }\nvar out = f();')).toEqual([
      'f: ir/from-ast: identifier "Iterator" is not in scope in f',
    ]);
  });

  // (#8213) The realm holds these global functions.
  it("answers typeof of a global function as node does, at top level and in a function", async () => {
    await agreesWithNode(
      "function f() { return typeof parseInt + typeof isNaN; }\n" +
        "var out = typeof parseInt + typeof parseFloat + typeof isNaN + typeof isFinite + typeof eval + f();",
    );
  });

  // (#7354 G1) The Error constructors are the realm's function objects now; (#7350 B3a) so are the wrappers.
  it("answers typeof of an Error constructor as node does", async () => {
    await agreesWithNode(
      "var out = typeof Error + typeof TypeError + typeof RangeError + typeof SyntaxError + typeof ReferenceError" +
        ' + typeof EvalError + typeof URIError + (typeof TypeError === "function");',
    );
  });

  // (#7352) and Array, (#7574) and Object.
  it("answers typeof of a wrapper constructor, of Array and of Object as node does", async () => {
    await agreesWithNode(
      "var out = typeof String + typeof Number + typeof Boolean + typeof Array + typeof Object" +
        ' + (typeof Number === "function");\n' +
        "function f() { return typeof Boolean; }\nout = out + f();",
    );
  });

  // (#8928) The realm provides the number parsers.
  it("answers typeof of parseInt and parseFloat as node does", async () => {
    await agreesWithNode('var out = typeof parseInt + typeof Number.parseFloat + (typeof parseFloat === "function");');
  });

  // (#7709) The realm provides its plain objects, (#7608) the global object and (#8572) the URI functions.
  it("answers typeof of Math, JSON, globalThis and encodeURIComponent as node does", async () => {
    await agreesWithNode("var out = typeof Math + typeof JSON + typeof globalThis + typeof encodeURIComponent;");
  });

  // (#7645) The realm provides Date.
  it("answers typeof of Date as node does", async () => {
    await agreesWithNode('var out = typeof Date + (typeof Date === "function");');
  });

  // (#7699) The realm provides RegExp.
  it("answers typeof of RegExp as node does", async () => {
    await agreesWithNode('var out = typeof RegExp + (typeof RegExp === "function");');
  });

  it("answers the global values and a name nothing declares as node does", async () => {
    await agreesWithNode(
      'var out = typeof undefined + typeof NaN + typeof Infinity + typeof zzz + (typeof zzz === "undefined");\n' +
        "function f() { return typeof NaN + typeof qqq; }\nout = out + f();",
    );
  });

  it("answers a program's own variable of a standard name as node does", async () => {
    await agreesWithNode(
      'var Math = 1;\nvar out = typeof Math;\nfunction f() { var Object = "s"; return typeof Object; }\nout = out + f();',
    );
  });

  // The checker merges a script's `function parseInt` with the lib's; the read of it as a value refuses, as before.
  it("refuses typeof of a script function that shares a standard name", async () => {
    expect(await refusal("function parseInt() { return 2; }\nvar t = typeof parseInt;\n")).toContain(
      'identifier "parseInt" is not in scope in <module-init>',
    );
  });
});
