// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8907 — a `Function` site whose texts are seen in the calls of the function around it (`known-function-texts.ts`).
import { afterEach, describe, expect, it, vi } from "vitest";
import { literalDynamicCodeTexts } from "../src/ir/eval/literal-dynamic-code.js";
import { abortsAtRunTime, agreesWithNode, runnerOptions, runPrepared } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const texts = (source: string) => literalDynamicCodeTexts("test.js", source, true).map(({ text }) => text);

describe("#8907 — the candidate texts", () => {
  it("are one per distinct set of constant arguments", () => {
    const found = texts(
      `function make(a, b) { return new Function(a, "return " + b); } make("x", "x"); make("y", "y"); make("x", "x");`,
    );
    expect(found).toHaveLength(2);
    expect(found[0]).toContain("return x");
    expect(found[1]).toContain("return y");
  });

  it.each([
    ["no call passes a constant", `function make(b) { return Function("return " + b); } make(other);`],
    ["the text has a syntax error", `function make(b) { return Function("return " + b); } make(")");`],
    ["an argument is no string addition", `function make(b) { return Function(b.text); } make("1");`],
    ["the site is in no function declaration", `var make = function (b) { return Function(b); }; make("1");`],
    ["Function is a binding of the program", `function make(Function, b) { return Function(b); } make(f, "1");`],
  ])("are none where %s", (_label, source) => {
    expect(texts(source)).toEqual([]);
  });
});

describe("#8907 — the site when it runs", () => {
  it("makes a fresh function of the text it was called with", async () => {
    await agreesWithNode(
      `function make(a, b) { return new Function(a, "return " + b); }
function subClass(type) { return Function("return class My" + type + " extends " + type + " {}")(); }
var out = make("x", "x + 1")(3) + "|" + make("y", "y * 2")(3) + "|" + make("x", "x + 1").name;
var Bytes = subClass("Uint8Array");
var bytes = new Bytes(4);
out += "|" + Bytes.name + "|" + bytes.length + "|" + (bytes instanceof Uint8Array) + "|" + (bytes.constructor === Bytes);
out += "|" + (make("x", "x + 1") === make("x", "x + 1"));`,
      true,
      runnerOptions(),
    );
  }, 180000);

  it.each([
    [
      "a candidate that does not compile takes no literal text with it",
      `function make(b) { return Function(b); }
var out = Function("return '1'")();
if (out === "2") make("class A extends Function {}; return new A()");`,
    ],
    [
      "classes that are no top-level declaration stand beside dynamic texts",
      `function make(b) { return Function("return " + b)(); }
var K = class { m() { return "K"; } };
function nested() { class C { m() { return "C"; } } return new C().m(); }
var out = make("typeof C") + nested() + new K().m();`,
    ],
  ])("%s", (_label, source) => agreesWithNode(source, true, runnerOptions()), 180000);

  it("reads a class that is the value of a global var", async () => {
    // A Script's `var` is a global binding, which node's function body around `agreesWithNode` programs is not.
    const source = `function make(b) { return Function("return " + b)(); }
var K = class {};
if (make("typeof K") !== "function" || make("K") !== K) throw 1;`;
    expect(await runPrepared(source, runnerOptions())).toBe("returned");
  }, 180000);

  it("aborts where a direct eval names a nested class", async () => {
    await abortsAtRunTime(
      `function f() { class C {} return eval("new C()"); }
f();`,
      runnerOptions(),
    );
  }, 180000);

  it("aborts on a text that no call shows", async () => {
    await abortsAtRunTime(
      `function make(b) { return Function("return " + b)(); }
make("1"); var hidden = ["2"]; make(hidden[0]);`,
      runnerOptions(),
    );
  }, 180000);
});
