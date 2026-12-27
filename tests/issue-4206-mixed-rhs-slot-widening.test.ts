// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itCompletesAsNode } from "./helpers/answers-as-node.js";

/** Each script throws when something is wrong. */
const SCRIPTS = {
  "a homogeneously-assigned string `var` keeps its narrow string slot": `var s = "a"; s = "b"; if (s !== "b") throw new Error("str->str: " + String(s));`,
  "a statically-known number stored into a string slot already widened (#4204)": `var s = "a"; s = 1; if ("" + s !== "1") throw new Error("literal: " + String(s));`,
  "an `any`-returning call into a string slot survives concatenation": `function id(x) { return x; }
        var result = "result";
        result = id(1);
        if (result !== 1) throw new Error("value lost: " + String(result));
        if ("" + result !== "1") throw new Error("concat: " + ("" + result));`,
  "the with-statement shape from S12.10_A3.1_T2 keeps the caught value": `this.p1 = 1;
        var result = "result";
        var myObj = { p1: "a", value: "myObj_value" };
        try {
          with (myObj) {
            p1 = "x1";
            throw value;
          }
        } catch (e) {
          result = p1;
        }
        if (result !== 1) throw new Error("result === 1, actual " + String(result));
        if (myObj.p1 !== "x1") throw new Error('myObj.p1 === "x1", actual ' + String(myObj.p1));`,
  "a number-initialized slot also widens on a `mixed` right-hand side": `function id(x) { return x; }
        var n = 2;
        n = id("s");
        if (n !== "s") throw new Error("number slot lost the string: " + String(n));`,
  "the ordinary declaration order is unaffected": `var f = function () { var value = "value"; return value; };
        var r = f();
        if (r !== "value") throw new Error("normal order: " + String(r));`,
  "a bare `var` (no initializer) already read as undefined": `var f = function () { var value; return value; };
        var r = f();
        if (r !== undefined) throw new Error("bare var: " + String(r));`,
  "a string-initialized local reads `undefined` before its declaration": `var f = function () {
          return value;
          var value = "value";
        };
        var r;
        r = f();
        if (r !== undefined) throw new Error("expected undefined, got " + String(r));
        if (r === null) throw new Error("read back null");`,
  "the same shape inside a `with` body, where the checker resolves nothing": `var myObj = { value: "myObj_value" };
        var r;
        with (myObj) {
          var f = function () {
            return value;
            var value = "value";
          };
          r = f();
        }
        if (r !== undefined) throw new Error("expected undefined, got " + String(r));`,
  "a with-body closure called AFTER the with also returns undefined": `var myObj = { zz: 1 };
        var r;
        with (myObj) {
          var f = function () {
            return value;
            var value = "value";
          };
        }
        r = f();
        if (r !== undefined) throw new Error("expected undefined, got " + String(r));`,
};

describe("#4206 a", () => {
  itCompletesAsNode(SCRIPTS);
});
