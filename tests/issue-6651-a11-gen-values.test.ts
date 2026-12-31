// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#6651, slice A11) Which `this` a method sees that is called without its object, what `yield` gives back,
// setters with a computed name, and `arguments` and function names that parameter defaults and inner functions read.
import { describe } from "vitest";
import { scriptRowsAgreeWithNode } from "./helpers/script-rows.js";

describe("#6651 A11: methods and generators", () => {
  scriptRowsAgreeWithNode([
    [
      "sloppy generator method called bare: `this` is the global object",
      `
var global = (function () { return this; })();
var thisValue = null;
var method = { *method() { thisValue = this; } }.method;
method().next();
return thisValue === global ? 1 : thisValue === null ? 2 : 3;`,
    ],
    [
      "generator method with its own 'use strict' called bare: `this` is undefined",
      `
var thisValue = null;
var method = { *method() {
        'use strict';
        thisValue = this;
    } }.method;
method().next();
return thisValue === undefined ? 1 : thisValue === null ? 2 : 3;`,
    ],
    [
      "sloppy plain method called bare: `this` is the global object",
      `
var global = (function () { return this; })();
var thisValue = null;
var method = { method() { thisValue = this; } }.method;
method();
return thisValue === global ? 1 : thisValue === null ? 2 : 3;`,
    ],
    [
      "plain method with its own 'use strict' called bare: `this` is undefined",
      `
var thisValue = null;
var method = { method() {
        'use strict';
        thisValue = this;
    } }.method;
method();
return thisValue === undefined ? 1 : thisValue === null ? 2 : 3;`,
    ],
    [
      "a plain method invoked with a foreign receiver sees that receiver",
      `
var thisValue = null;
var other = { z: 1 };
var method = { method() { thisValue = this; } }.method;
method.call(other);
return thisValue === other ? 1 : thisValue === null ? 2 : 3;`,
    ],
    [
      "a bound call still sees its own object, bare and through `this.x`",
      `
var seen = null;
var obj = { v: 5, m() { seen = this; return this.v; }, *g() { seen = this; yield this.v; } };
var s = 0;
if (obj.m() === 5 && seen === obj)
    s += 1;
seen = null;
var r = obj.g().next();
if (r.value === 5 && seen === obj)
    s += 10;
return s;`,
    ],
    [
      "`var gen = C.prototype.gen; gen()` drives the body",
      `
class C {
    *gen() { yield 1; }
}
var gen = C.prototype.gen;
var r = gen().next();
return r.value === 1 && r.done === false ? 1 : 0;`,
    ],
    [
      "the yield-spread-arr row shape: an unbound class generator method re-yields a sent array",
      `
var arr = ['a', 'b', 'c'];
var callCount = 0;
class C {
    *gen() { callCount += 1; yield [...(yield)]; }
}
var gen = C.prototype.gen;
var iter = gen();
iter.next(false);
var item = iter.next(arr);
var value = item.value;
return value !== arr && value.length === 3 && value[0] === 'a' && value[2] === 'c' && item.done === false && callCount === 1 ? 1 : 0;`,
    ],
    [
      "an unbound class generator method that reads `this` throws a catchable TypeError",
      `
class C {
    x = 1;
    *gen() { yield this.x; }
}
var gen = C.prototype.gen;
try {
    gen().next();
    return 0;
}
catch (e) {
    return e instanceof TypeError ? 1 : 2;
}`,
    ],
    [
      "the same method called through an instance still yields",
      `
class C {
    *gen() { yield 1; }
}
return new C().gen().next().value === 1 ? 1 : 0;`,
    ],
    [
      "`actual = yield` stores the object `next(obj)` sent",
      `
var actual;
function* g() { actual = yield; }
var expected = {};
var iter = g();
var r1 = iter.next();
if (r1.done !== false || actual !== undefined)
    return 2;
var r2 = iter.next(expected);
return r2.done === true && actual === expected ? 1 : 0;`,
    ],
    [
      "a bare yield yields undefined and a no-argument `next()` resumes it with undefined",
      `
var actual = 7;
function* g() { actual = yield; }
var iter = g();
var r1 = iter.next();
var r2 = iter.next();
return Object.is(r1.value, undefined) && Object.is(r2.value, undefined) && Object.is(actual, undefined) ? 1 : 0;`,
    ],
    [
      "a yield consumed inside a larger expression keeps a sent string",
      `
var t;
function* g() { t = (yield 1) + '!'; }
var iter = g();
iter.next();
var r = iter.next('a');
return t === 'a!' && r.done ? 1 : 0;`,
    ],
    [
      "a generator that is sent numbers adds them",
      `
var total = 0;
function* g() { total = (yield 1) + 1; }
var it = g();
it.next();
it.next(41);
return total;`,
    ],
    [
      "a static setter keyed by `yield` inside a generator runs on `C.key = v`",
      `
var yieldSet, C;
function* g() {
    class C_ {
        static get [yield]() { return 'get yield'; }
        static set [yield](param) { yieldSet = param; }
    }
    C = C_;
}
var iter = g();
iter.next();
iter.next('first');
iter.next('second');
C.second = 'set yield';
return C.first === 'get yield' && yieldSet === 'set yield' && C.second === undefined ? 1 : 0;`,
    ],
    [
      "a runtime-keyed INSTANCE setter runs through the prototype, and its getter still answers",
      `
var log = [];
function mk(k) {
    class C {
        set [k](v) { log.push(v); }
        get [k]() { return 'g'; }
    }
    return C;
}
var C = mk('x');
var c = new C();
c.x = 1;
return log[0] === 1 && c.x === 'g' ? 1 : 0;`,
    ],
    [
      "a key with no setter on the class chain is still an ordinary own write",
      `
function mk(k) { class C {
    static get [k]() { return 1; }
} return C; }
var C = mk('a');
C.b = 5;
return C.b === 5 && C.a === 1 ? 1 : 0;`,
    ],
    [
      "an object-literal method's parameter default reads `arguments` (plain and generator)",
      `
var gp = [], gm = [];
var obj = {
    *method(x = arguments[2], y = arguments[3], z) { gm.push(x, y, z); },
    plain(x = arguments[2], y = arguments[3], z) { gp.push(x, y, z); },
};
function ok(a) { return a[0] === 'third' && a[1] === 'fourth' && a[2] === 'third'; }
obj.plain(undefined, undefined, 'third', 'fourth');
obj.method(undefined, undefined, 'third', 'fourth').next();
return ok(gp) && ok(gm) ? 1 : 0;`,
    ],
    [
      "a simple-list object-literal method still reads its arguments object",
      `
var o = { m(a) { return arguments[0]; } };
return o.m(7);`,
    ],
    [
      "a nested closure's sloppy write to a named function expression's own name is ignored",
      `
var probe, setIt;
var f = function g() { probe = function () { return g; }; setIt = function () { g = null; }; };
var h = function* k(_ = (setIt = function () { k = null; })) { probe = function () { return k; }; };
f();
setIt();
var s = probe() === f ? 1 : 0;
h().next();
setIt();
return s + (probe() === h ? 10 : 0);`,
    ],
    [
      "the same nested write in strict code throws a TypeError",
      `
var setIt;
var f = function g() {
    "use strict";
    setIt = function () { g = null; };
};
f();
try {
    setIt();
    return 0;
}
catch (e) {
    return e instanceof TypeError ? 1 : 2;
}`,
    ],
    [
      "a nested write to a same-named inner variable still writes",
      `
var probe, setIt;
var f = function g() { var g = 1; setIt = function () { g = 2; }; probe = function () { return g; }; };
f();
setIt();
return probe();`,
    ],
  ]);
});
