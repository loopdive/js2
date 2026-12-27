// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#6651, slice I7) A rest parameter is a view of the last arguments: `arguments` counts each of them.
import { describe } from "vitest";
import { scriptRowsAgreeWithNode } from "./helpers/script-rows.js";

describe("#6651 I7: rest parameters and arguments", () => {
  scriptRowsAgreeWithNode([
    [
      "function declaration: arguments.length and arguments[i] cover the rest tail",
      `
function f(x, ...a) {
    return arguments.length * 10 + (arguments[2] === 3 ? 1 : 0);
}
function test() { return f(1, 2, 3); }
return test();`,
    ],
    [
      "short call: an absent fixed formal is not counted",
      `
function k(x, y, ...a) { return arguments.length; }
function test() { return k(1) * 10 + k(1, 2, 3, 4); }
return test();`,
    ],
    [
      "typed rest elements are boxed into arguments",
      `
function f(x, ...a) {
    return arguments.length * 10 + (arguments[2] === 3 ? 1 : 0);
}
function g(x, ...a) {
    return arguments.length * 10 + (arguments[1] === "b" ? 1 : 0);
}
function test() { return f(1, 2, 3) * 100 + g("a", "b", "c"); }
return test();`,
    ],
    [
      "class constructor + super(...) (with-new-target.js shape)",
      `
var out = 0;
class Base {
    constructor(...a) { out += arguments.length * 1000 + a.length * 100; }
}
class Child extends Base {
    constructor(...b) {
        super(1, 2, 3);
        out += arguments.length * 10 + b.length;
    }
}
function test() { new Child(1, 2, 3, 4); return out; }
return test();`,
    ],
    [
      "class method, static method and object-literal method",
      `
class C {
    m(x, ...a) { return arguments.length; }
    static s(x, ...a) { return arguments.length; }
}
var o = { om(x, ...a) { return arguments.length; } };
function test() {
    return new C().m(1, 2, 3) * 100 + C.s(1, 2, 3, 4) * 10 + o.om(1, 2);
}
return test();`,
    ],
    [
      "function expression with rest",
      `
var g = function (x, ...a) { return arguments.length * 10 + (arguments[2] === 3 ? 1 : 0); };
function test() { return g(1, 2, 3); }
return test();`,
    ],
    [
      "simple parameter list keeps its call-site argument count",
      `
function k2(x, y) { return arguments.length; }
function test() { return k2(1) * 10 + k2(1, 2, 3); }
return test();`,
    ],
    [
      "((...args) => args)() is an empty array; (1,2,3) packs all three",
      `
function shape(v, n) {
    if (v === null)
        return 2;
    if (v === undefined)
        return 3;
    if (typeof v !== "object")
        return 4;
    return v.length === n ? 1 : 5;
}
function test() {
    return shape(((...args) => args)(), 0) * 10 + shape(((...args) => args)(1, 2, 3), 3);
}
return test();`,
    ],
    [
      "fixed formals before the rest (arrow-function.js shape)",
      `
function test() {
    var r = ((a, b, ...c) => c)(1, 2, 3, 4, 5);
    var e = ((a, b, ...c) => c)(1);
    return r.length * 100 + (r[0] === 3 ? 10 : 0) + e.length;
}
return test();`,
    ],
  ]);
});
