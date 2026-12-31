// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#6611 `new <ctor value>(…)` above eight arguments, standalone", () => {
  itAnswersAsNode([
    [
      "CONTROL: a module-local class was already correct at ten arguments",
      `let __s = "";
    export function prepare() { try { __s = "" + ((() => {
        class W {
          constructor(a, b, c, d, e, f, g, h, i, j) { this.sum = a+b+c+d+e+f+g+h+i+j; this.first = a; }
        }
        const reg = {}; reg["%W%"] = W;
        const C = reg["%W%"];
        let marks = 0;
        const t = (v) => { marks = marks + 1; return v; };
        const o = new C(t(1), t(2), t(3), t(4), t(5), t(6), t(7), t(8), t(9), t(10));
        return o.sum + "/" + o.first + "/" + marks; })()); } catch (e) { __s = "!" + (e && e.message ? e.message : e); } return __s.length; }
    export function at(i) { return __s.charCodeAt(i); }`,
      [["prepare"], ["at", 0], ["at", 1], ["at", 2], ["at", 3], ["at", 4], ["at", 5], ["at", 6]],
    ],
    [
      "CONTROL: the admission ceiling still has a top",
      `let __s = "";
    export function prepare() { try { __s = "" + ((() => {
        class W { constructor() { this.n = arguments.length; } }
        const reg = {}; reg["%W%"] = W;
        const C = reg["%W%"];
        const a = new C(1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16);
        const b = new C(1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17);
        return (a === null ? "null" : "16") + "/" + (b === null ? "null" : "17"); })()); } catch (e) { __s = "!" + (e && e.message ? e.message : e); } return __s.length; }
    export function at(i) { return __s.charCodeAt(i); }`,
      [["prepare"], ["at", 0], ["at", 1], ["at", 2], ["at", 3], ["at", 4]],
    ],
  ]);
});
