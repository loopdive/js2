// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10512) A named store is observable. It doesn't call every method inherited by the value.
import { describe, expect, it } from "vitest";
import type { Assumptions } from "../src/ir/analysis/object-flow/known-types.js";
import { isOnlyInt32 } from "../src/ir/analysis/object-flow/numbers.js";
import { expectScriptCompletes } from "./helpers/answers-as-node.js";
import { flowOver } from "./helpers/script-flow.js";

const script = `var count = 4;
  Object.defineProperty(Object.prototype, "touch", {value: function (value) { count = value; }});
  globalThis.published = function (arg) { return arg; };
`;
function atEnd(source: string, assumptions?: Assumptions) {
  const { known, last } = flowOver(`${source}\ncount;`, assumptions);
  return known.expression(last);
}

describe("#10512 what publishing a function exposes", () => {
  it("keeps the number in both passes over the script", () => {
    for (const isCompiled of [false, true]) expect(isOnlyInt32(atEnd(script, { isCompiled }))).toBe(true);
  });

  it.each([
    ["a call with unknown arguments", "globalThis.setCount = function (x) { count = x; };"],
    ["a method on the function", "globalThis.published.set = function (x) { count = x; };"],
    ["an object from the call", "globalThis.get = function () { return { set(x) { count = x; } }; };"],
    ["an exposed prototype", "globalThis.shared = Object.prototype;"],
    ["a call to unknown code", "globalThis.send = function (f) { f(globalThis.published); };"],
  ])("still accounts for %s", (_, extra) => {
    expect(atEnd(script + extra).open).toBeDefined();
  });

  it("keeps library and host access to inherited properties", () => {
    expect(atEnd(script, { hasLibrary: true }).open).toBeDefined();
    expect(atEnd(script, { suppliedGlobals: ["host"] }).open).toBeDefined();
  });

  it("retains properties that built-ins can read", () => {
    for (const key of ['"toJSON"', "Symbol()"]) {
      expect(isOnlyInt32(atEnd(script.replace('"touch"', key)))).toBe(false);
    }
  });

  it.each(["{}", "{ child: {}, touch: null }", "globalThis.published"])(
    "follows inherited property lists when a built-in reads %s",
    async (receiver) => {
      const source = `var count = 4;
        Object.prototype.touch = { get inner() { count = "ran"; return 0; }, touch: null };
        globalThis.published = {};
        JSON.stringify(${receiver}, ["child", "touch", "inner"]);`;
      for (const isCompiled of [false, true]) expect(atEnd(source, { isCompiled }).types.has("string")).toBe(true);
      await expectScriptCompletes(source + "if (count !== 'ran') throw new Error('inherited getter was lost');");
    },
  );

  it("runs inherited getters", () => {
    const source = `var count = 4;
      Object.defineProperty(Object.prototype, "touch", { get() { count = "ran"; return 2; } });
      globalThis.published = function () {};`;
    expect(atEnd(source).types.has("string")).toBe(true);
  });

  it.each([
    "globalThis.published.touch('ran');",
    "const alias = globalThis.published; alias['to' + 'uch']('ran');",
    "const method = globalThis.published.touch; method('ran');",
  ])("follows an actual read in %s", async (code) => {
    expect(atEnd(script + code).types.has("string")).toBe(true);
    await expectScriptCompletes(script + code + "if (count !== 'ran') throw new Error('method was lost');");
  });
});
