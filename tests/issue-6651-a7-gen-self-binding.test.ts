// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#6651, slice A7) The own name of a function expression cannot be reassigned, unless something inside has the same name;
// methods with computed keys; the prototype of generator functions.
import { describe } from "vitest";
import { scriptRowsAgreeWithNode } from "./helpers/script-rows.js";

describe("#6651 A7: own names of function expressions", () => {
  scriptRowsAgreeWithNode([
    [
      "strict: the write throws a TypeError from next()",
      `
"use strict";
var ref = function* g() { g = 1; yield 5; };
try {
    ref().next();
    return 1;
}
catch (e) {
    return e instanceof TypeError ? 2 : 3;
}`,
    ],
    [
      "sloppy: the write is ignored and the name still denotes the generator",
      `
var ref = function* g() { g = 1; yield g; };
return ref().next().value === ref ? 1 : 0;`,
    ],
    [
      "strict, from an inlined arrow: the write throws a TypeError",
      `
"use strict";
var ref = function* g() { (() => { g = 1; })(); yield 5; };
try {
    ref().next();
    return 1;
}
catch (e) {
    return e instanceof TypeError ? 2 : 3;
}`,
    ],
    [
      "a generator that delegates to itself by name runs natively",
      `
var gen = function* s(n) { yield n; if (n > 0)
    yield* s(n - 1); };
var acc = 0;
for (var v of gen(2))
    acc = acc * 10 + v;
return acc;`,
    ],
    [
      "non-generator: throws a TypeError in strict code",
      `
"use strict";
try {
    (function f() { f = 1; })();
    return 1;
}
catch (e) {
    return e instanceof TypeError ? 2 : 3;
}`,
    ],
    // #8896 gap: `var` with the name of the function expression around it is refused as a redeclaration.
    [
      "sloppy: body var",
      `
return (function f() { var f = 1; f = 2; return f; })();`,
      "gap",
    ],
    [
      "sloppy: parameter",
      `
return (function f(f) { f = 3; return f; })(1);`,
    ],
    [
      "sloppy: body let",
      `
return (function f() { let f = 1; f = 5; return f; })();`,
    ],
    [
      "sloppy: block let, the name is the function again after the block",
      `
return (function f() { var r; {
    let f = 1;
    f = 6;
    r = f;
} return r === 6 && typeof f === "function" ? 1 : 0; })();`,
    ],
    [
      "sloppy: catch parameter",
      `
return (function f() { try {
    throw 1;
}
catch (f) {
    f = 8;
    return f;
} })();`,
    ],
    // #8896 gap: `var` with the name of the function expression around it is refused as a redeclaration.
    [
      "sloppy: generator body var",
      `
var g = function* h() { var h = 1; h = 4; yield h; };
return g().next().value;`,
      "gap",
    ],
    // #8896 gap: `var` with the name of the function expression around it is refused as a redeclaration.
    [
      "strict: body var",
      `
"use strict";
return (function f() { var f = 1; f = 2; return f; })();`,
      "gap",
    ],
    [
      "strict: parameter",
      `
"use strict";
return (function f(f) { f = 3; return f; })(1);`,
    ],
    [
      "strict: body let",
      `
"use strict";
return (function f() { let f = 1; f = 5; return f; })();`,
    ],
    [
      "strict: block let, the name is the function again after the block",
      `
"use strict";
return (function f() { var r; {
    let f = 1;
    f = 6;
    r = f;
} return r === 6 && typeof f === "function" ? 1 : 0; })();`,
    ],
    [
      "strict: catch parameter",
      `
"use strict";
return (function f() { try {
    throw 1;
}
catch (f) {
    f = 8;
    return f;
} })();`,
    ],
    // #8896 gap: `var` with the name of the function expression around it is refused as a redeclaration.
    [
      "strict: generator body var",
      `
"use strict";
var g = function* h() { var h = 1; h = 4; yield h; };
return g().next().value;`,
      "gap",
    ],
    [
      "method and generator method keyed by a var",
      `
var k = 'm';
var o = { [k]() { return 7; }, *[k + 'g']() { yield 9; } };
return Object.prototype.hasOwnProperty.call(o, 'm') && o.m() === 7 && o.mg().next().value === 9 ? 1 : 0;`,
    ],
    [
      "a key read from a variable set twice has its new value",
      `
var k = 'a';
k = 'b';
var o = { [k]() { return 1; } };
return Object.prototype.hasOwnProperty.call(o, 'a') ? 0 : 1;`,
    ],
    [
      "is %GeneratorFunction.prototype%, whose [[Prototype]] is %Function.prototype%",
      `
function f() { }
var g = function* () { };
const gp = Object.getPrototypeOf(g);
let r = 0;
if (gp === Object.getPrototypeOf(function* () { }))
    r |= 1;
if (Object.getPrototypeOf(gp) === Object.getPrototypeOf(f))
    r |= 2;
return r;`,
    ],
    [
      "a variable that no longer holds a generator function",
      `
var g = function* () { };
g = function () { };
return Object.getPrototypeOf(g) === Object.getPrototypeOf(function* () { }) ? 0 : 1;`,
    ],
  ]);
});
