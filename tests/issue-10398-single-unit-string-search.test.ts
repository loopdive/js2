// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { finalIr } from "../scripts/annotate-ir.mts";
import { functionContents } from "../src/ir/analysis/function-contents.js";
import { calledIntrinsic } from "../src/ir/core/node-questions.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

describe("#10398 single UTF-16 unit search", () => {
  it("uses a typed scan outside loops only for one unit at a zero start", () => {
    const source = String.raw`
      export function run(s) {
        if (typeof s !== "string") throw 0;
        if (s.includes("\ud83e")) return s.indexOf("\udd84");
        return s.indexOf("") + s.indexOf("🦄") + s.indexOf("x", 1);
      }`;
    const run = finalIr("search.js", source).ir.functions.find(({ name }) => name === "run")!;
    const names = functionContents(run).ofKind("call").map(calledIntrinsic);
    expect(names.filter((name) => name === "js.object.string-index-of-unit")).toHaveLength(2);
    expect(names.filter((name) => name === "js.object.string-index-of")).toHaveLength(3);
  });

  for (const backend of ["wasmgc", "linear"] as const) {
    it(backend + " counts code units from the slice and respects positions and substring boundaries", async () => {
      await agreesWithNode(
        String.raw`
        var out = "";
        function check(s) {
          out += s.indexOf("\0") + ":" + s.indexOf("\ud83e") + ":" + s.indexOf("\udd84");
          out += ":" + s.indexOf("\uffff") + ":" + s.includes("x") + ":" + s.indexOf("x");
          out += ":" + s.indexOf("x", -Infinity) + ":" + s.indexOf("x", 2) + ":" + s.includes("x", Infinity);
          out += ":" + s.indexOf("", 2) + ":" + s.indexOf("🦄") + ":" + s.includes("xy") + ";";
        }
        var values = ["", "x", "yx", "xyxy", "aaaaax", "0123456789x", "\uffff\0🦄x", "x\ud83ex\udd84"];
        for (var i = 0; i < values.length; i++) {
          var s = values[i];
          check(("x" + s + "x").slice(1, -1));
          check(s + values[(i + 1) % values.length]);
        }`,
        true,
        { ...runnerOptions(), ...laneOptions(backend) },
        freshRealmOut,
      );
    });
    it(backend + " keeps method selection, coercion order and exceptions observable", async () => {
      await agreesWithNode(
        `
        var out = "";
        var text = { toString() { out += "t"; return "0x0"; } };
        var needle = { get [Symbol.match]() { out += "m"; return false; }, toString() { out += "n"; return "x"; } };
        var pos = { valueOf() { out += "p"; return 0; } };
        var found = String.prototype.includes.call(text, needle, pos);
        out += found;
        try { "x".includes({ get [Symbol.match]() { throw "bad"; } }, pos); } catch (e) { out += e; }
        try { "x".includes(/x/, pos); } catch (e) { out += e.name; }
        function test(s) { return s.includes("a") || s.includes("b"); }
        var child = Object.create({ get includes() {
          out += "g";
          return function (v) { out += v; return v === "b"; };
        }});
        var inherited = test(child);
        out += inherited;
        var before = test("b");
        String.prototype.includes = function(v) { out += v; return false; };
        var after = test("b");
        out += ":" + before + ":" + after;`,
        true,
        { ...runnerOptions(), ...laneOptions(backend) },
        freshRealmOut,
      );
    });
  }
});
