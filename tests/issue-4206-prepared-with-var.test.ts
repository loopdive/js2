// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, describe, expect, it, vi } from "vitest";
import { agreesWithNode, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

describe("Prepared Script var declarations in with", () => {
  it.each([
    [
      "keeps the hoisted binding when no object property is present",
      "var o = {}; var before = function(){ return x; }; var out = String(before()); " +
        "with(o){ var x = 'written'; } out += ',' + before() + ',' + String(o.x);",
    ],
    [
      "sets the property and keeps the outer binding undefined",
      "var o = {x: 2}; with(o){ var x = 7, y = 9; } var out = String(o.x) + ',' + String(x) + ',' + String(y);",
    ],
    [
      "runs object coercion once even when the declaration is bare",
      "var calls = 0; function receiver(){ calls++; return null; } var out = ''; " +
        "try { with(receiver()){ var x; } } catch(e){ out = e.name; } out += ',' + String(calls) + ',' + String(x);",
    ],
    [
      "retains the outer Unicode string when the object receives an ASCII initializer",
      "var word = '雪🚲'; var target = { word: 'before' }; " +
        "with(target){ var word = 'A'; } " +
        "function observe(local){return local + ',' + local.length + ',' + local.charCodeAt(0);}" +
        "var out = observe(word) + ',' + target.word;",
    ],
    [
      "uses the new ASCII string in the enclosing binding when the property is missing",
      "var word = '雪🚲'; var target = {}; with(target){ var word = 'A'; } " +
        "var out = word + ',' + word.length + ',' + word.charCodeAt(0) + ',' + String(target.word);",
    ],
    [
      "uses the receiver for an inherited setter",
      "var proto = {set x(v){ this.y = v; }}; var receiver = Object.create(proto); " +
        "with(receiver){ var x = 8; } var out = String(receiver.y) + ',' + String(x);",
    ],
  ])("%s", (_label, source) => agreesWithNode(source, true, runnerOptions()), 180_000);

  it("keeps a function-scoped dynamic with outside the Script var plan", async () => {
    const source = "function f(){ var o = {}; with(o){var x = 1;} return x; } f();";
    expect(await refusal(source, runnerOptions())).toContain("with target/body outside the closed-object IR slice");
  });

  it.each(["var inner = {}; with({x:1}){with(inner){var x = 2;}}", "with({x:1}){with({}){var x = 2;}}"])(
    "refuses an initializer requiring resolution through two with environments",
    async (source) => {
      expect(await refusal(source, runnerOptions())).toContain("nested var declaration");
    },
  );

  it.each(["var o = {x: 1}; with(o){var y = x;}", "var a = []; with(a){var values = 1;}"])(
    "refuses a with var requiring further environment lookup",
    async (source) => {
      expect(await refusal(source, runnerOptions())).toContain("nested var declaration");
    },
  );
});
