// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8907 — a `Function` site whose texts are seen in the calls of the function around it (`known-function-texts.ts`).
import { afterEach, describe, expect, it, vi } from "vitest";
import { literalDynamicCodeTexts } from "../src/ir/eval/literal-dynamic-code.js";
import { abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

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

  it("aborts on a text that no call shows", async () => {
    await abortsAtRunTime(
      `function make(b) { return Function("return " + b)(); }
make("1"); var hidden = ["2"]; make(hidden[0]);`,
      runnerOptions(),
    );
  }, 180000);
});
