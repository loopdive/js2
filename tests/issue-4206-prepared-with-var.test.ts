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
      "uses the receiver for an inherited setter",
      "var proto = {set x(v){ this.y = v; }}; var receiver = Object.create(proto); " +
        "with(receiver){ var x = 8; } var out = String(receiver.y) + ',' + String(x);",
    ],
  ])("%s", (_label, source) => agreesWithNode(source, true, runnerOptions()), 180_000);

  it.each(["var o = {x: 1}; with(o){var y = x;}", "var a = []; with(a){var values = 1;}"])(
    "refuses a with var requiring further environment lookup",
    async (source) => {
      expect(await refusal(source, runnerOptions())).toContain("nested var declaration");
    },
  );
});
