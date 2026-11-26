// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7455 PR 3 — the open-object home asks two separate questions: does the script var hold its initializer's object
// throughout (`scriptVarHoldsItsInitializer`), and does `Object.prototype` stay the realm's own
// (`objectPrototypeStaysRealms`). One program per route that writes the binding outside a plain assignment; each is
// refused. PRV-7455 found the first three: the checker binds their write to another declaration.
import { describe, expect, it } from "vitest";
import { analyzeSource } from "../src/checker/index.js";
import { scriptVarHoldsItsInitializer, type NamedVariableDeclaration } from "../src/ir/module-binding-script-var.js";
import { objectPrototypeStaysRealms } from "../src/shared/intrinsic-prototype-writes.js";
import { ts } from "../src/ts-api.js";

/** The first top-level `var o` of `source` (a sloppy script). */
function carrier(source: string): NamedVariableDeclaration {
  const { sourceFile } = analyzeSource(source, "input.js");
  for (const statement of sourceFile.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    const declaration = statement.declarationList.declarations.find(
      (d) => ts.isIdentifier(d.name) && d.name.text === "o",
    );
    if (declaration) return declaration as NamedVariableDeclaration;
  }
  throw new Error("no top-level var o");
}

const holds = (source: string) => scriptVarHoldsItsInitializer(carrier(source));
const use = 'o.hasOwnProperty("x");';

describe("#7455 the open-object binding question, route by route", () => {
  it("admits a carrier that is only read", () => {
    expect(holds(`var o = {}; ${use}`)).toBe(true);
  });

  it("admits a member store on the carrier (a .js expando is not a binding write)", () => {
    expect(holds(`var o = {}; o.p = 1; ${use}`)).toBe(true);
  });

  it("admits a same-named key of another object literal", () => {
    expect(holds(`var o = {}; var q = { o: 1 }; ${use}`)).toBe(true);
  });

  it.each([
    ["a plain assignment", `var o = {}; o = {}; ${use}`],
    ["an update in a function", `var o = {}; function w() { o++; } ${use}`],
    ["a destructuring target", `var o = {}; [o] = [{}]; ${use}`],
    [
      "a parameter initializer writing a body var (§10.2.11)",
      `var o = {}; function w(a = (o = 1)) { var o; } w(); ${use}`,
    ],
    ["an Annex B block function (§B.3.3)", `var o = {}; { function o() {} } ${use}`],
    ["a catch parameter re-declared by var (§B.3.5)", `var o = {}; try {} catch (o) { var o = 1; } ${use}`],
    ["a second var declaration", `var o = {}; var o = {}; ${use}`],
    ["a shorthand destructuring target", `var o = {}; var q = { o: 1 }; ({ o } = q); ${use}`],
    ["a for-in head", `var o = {}; for (o in { a: 1 }) {} ${use}`],
    [
      "a same-named parameter in an unrelated function (a second binding site)",
      `var o = {}; function g(o) { return o; } ${use}`,
    ],
    [
      "a same-named local in an unrelated function (a second binding site)",
      `var o = {}; function g() { var o = 1; return o; } ${use}`,
    ],
    ["\`delete o\` (counted as a write, conservatively, as before)", `var o = {}; delete o; ${use}`],
    ["with", `var o = {}; with ({}) { o = 1; } ${use}`],
    ["direct eval", `var o = {}; eval("o = 1"); ${use}`],
    ["indirect eval", `var o = {}; (0, eval)("o = 1"); ${use}`],
    ["a member store on the global object", `var o = {}; this.o = 1; ${use}`],
    [
      "a same-named member store on any object (it may be the global object)",
      `var o = {}; var q = {}; q.o = 2; ${use}`,
    ],
    ["the global object escaping", `var o = {}; var g = this; g["o"] = 1; ${use}`],
  ])("refuses %s", (_route, source) => {
    expect(holds(source)).toBe(false);
  });

  it("asks the realm question separately", () => {
    const realm = (source: string) => objectPrototypeStaysRealms(carrier(source).getSourceFile());
    expect(realm(`var o = {}; ${use}`)).toBe(true);
    expect(realm(`var o = {}; Object.prototype.hasOwnProperty = function () {}; ${use}`)).toBe(false);
    expect(realm(`var o = {}; Object.setPrototypeOf(o, null); ${use}`)).toBe(false);
  });
});
