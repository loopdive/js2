// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8300) A Script has one binding per top-level function name (ES5 §10.5, §16.1.7 GlobalDeclarationInstantiation):
// it holds the last declaration's function object before any code runs, and a `var` of the name only stores its
// initializer into it. Each program agrees with node on the Prepared path, and a wrong twin throws.
import { describe, expect, it } from "vitest";
import { ts } from "../src/ts-api.js";
import {
  functionVarStores,
  isRedeclaredScriptFunction,
  liveFunctionDeclaration,
  sharesFunctionBinding,
} from "../src/ir/modules/script-function-bindings.js";
import { agreesWithNode, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 240_000;

describe("#8300 Script function bindings", () => {
  it("answers the binding facts of a Script, and none of an ES module", () => {
    const parse = (text: string) => ts.createSourceFile("test.js", text, ts.ScriptTarget.ES2022, true);
    const script = parse(
      "var f = 1; function f() {} var g; function f() {} function g() {} for (var h;;); function h() {}",
    );
    const [first, last, g, h] = script.statements.filter(ts.isFunctionDeclaration);
    const [store, bare] = script.statements
      .filter(ts.isVariableStatement)
      .map((statement) => statement.declarationList.declarations[0]!);
    const loopHead = (script.statements.find(ts.isForStatement)!.initializer as ts.VariableDeclarationList)
      .declarations[0]!;
    expect([liveFunctionDeclaration(first!), liveFunctionDeclaration(last!)]).toEqual([last, last]);
    expect([first, last, g].map((declaration) => isRedeclaredScriptFunction(declaration!))).toEqual([
      true,
      true,
      false,
    ]);
    expect([store, bare, loopHead].map(sharesFunctionBinding)).toEqual([true, true, false]);
    expect([functionVarStores(first!), functionVarStores(g!), functionVarStores(h!)]).toEqual([[store], [], []]);

    const module = parse("export {}; function f() {} function f() {} var f = 1;");
    const [moduleFirst] = module.statements.filter(ts.isFunctionDeclaration);
    expect(liveFunctionDeclaration(moduleFirst!)).toBe(moduleFirst);
    expect(isRedeclaredScriptFunction(moduleFirst!)).toBe(false);
  });

  it(
    "calls, reads and constructs the last declaration of a name everywhere",
    () =>
      agreesWithNode(
        `var calls = [f(), viaOther()];
function f(a) { return 1; }
var g = f, mid = f() + 1;
function f(a, b) { return n(2) + "b"; }
function viaOther() { return f(); }
function n(k) { return k ? n(k - 1) + "!" : "n"; }
function n(k) { return k ? n(k - 1) + "?" : "m"; }
function F() { this.v = 1; }
function F() { this.v = 2; }
var out = [calls.join(","), g === f, typeof f, f.length, mid, n(1), new F().v].join("|");`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "stores a var's initializer into the function's binding when its statement runs",
    () =>
      agreesWithNode(
        `var log = [typeof f, typeof h];
var f = 1;
log.push(f + 1, typeof f);
function f() { return "decl"; }
var h = function () { return "expr"; };
function h() { return "decl"; }
function read() { return typeof f; }
var r;
try { f(); r = "called"; } catch (e) { r = e instanceof TypeError; }
var k;
function k() { return "k"; }
var out = [log.join(","), h(), read(), r, k()].join("|");`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "carries a void function's returned call as the dynamic value, and writes a redeclared name's one binding",
    () =>
      agreesWithNode(
        `function outer() { function inner() {} return inner(); }
function viaExpression() { return (function () {})(); }
function w() { return 1; }
function w() { return 2; }
var before = w();
w = function () { return 3; };
var out = [outer(), viaExpression(), before, w()].map(String).join("|");`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "refuses a var of the name that is no top-level identifier `var`",
    async () => {
      for (const source of [
        "for (var f = 0; f < 1; f++); function f() {} var out = String(f);",
        "{ var f = 1; } function f() {} var out = String(f);",
      ])
        expect(await refusal(source, runnerOptions())).toContain("shares its binding with a function declaration");
    },
    SLOW,
  );
});
