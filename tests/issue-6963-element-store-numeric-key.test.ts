// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#6963) `a[k] = v` with a computed key, in functions that take any object: numbers stay indices, and holes, frozen and defined elements behave as the language says.
import { describe } from "vitest";
import { scriptRowsAgreeWithNode } from "./helpers/script-rows.js";

/** The functions are called with more than one kind of object, and one array has a defined property. */
const CALLS = `function set(a, k, v) { try { a[k] = v; } catch (e) { return "T"; } return a[k]; }
function inc(a, k) { a[k] += 1; return a[k]; }
function pp(a, k) { a[k]++; return a[k]; }
function get(a, k) { return a[k]; }
set({}, "z", 0); inc({ z: 1 }, "z"); pp({ z: 1 }, "z"); get({}, "z");
Object.defineProperty([], "q", { value: 1 });`;

describe("#6963: storing an element with a computed key", () => {
  scriptRowsAgreeWithNode(
    [
      [
        "hole fill of new Array(n)",
        `
var h = new Array(4);
for (var i = 0; i < 4; i++)
    set(h, i, i * 2);
return h.join(',');`,
      ],
      [
        "mixed values into a [] + push array",
        `
var b = [];
for (var j = 0; j < 3; j++)
    b.push(0);
set(b, 1, 's');
set(b, 2, 2.5);
return get(b, 1) + '|' + get(b, 2) + '|' + b.length;`,
      ],
      [
        "kind-incompatible value into a number array keeps the value",
        `
var nums = [1, 2, 3];
set(nums, 0, 'str');
return typeof get(nums, 0) + ':' + get(nums, 0);`,
      ],
      [
        "out-of-bounds store grows (not a hole fill)",
        `
var g = [1, 2, 3];
set(g, 5, 8);
return g.length + '|' + g[5] + '|' + (4 in g);`,
      ],
      [
        "frozen array refuses",
        `
var fr = Object.freeze([1, 2]);
set(fr, 0, 5);
return fr[0];`,
      ],
      [
        "non-writable defined element refuses, neighbour stores",
        `
var nw = [1, 2, 3];
Object.defineProperty(nw, '1', { value: 20, writable: false });
set(nw, 1, 99);
set(nw, 2, 30);
return nw.join(',');`,
      ],
      [
        "accessor element invokes its setter",
        `
var acc = [1, 2, 3];
var seen = 0;
Object.defineProperty(acc, '0', { get: function () { return 42; }, set: function (v) { seen = v; } });
set(acc, 0, 11);
set(acc, 2, 12);
return acc[0] + '|' + seen + '|' + acc[2];`,
      ],
      [
        "compound and update stores",
        `
var c = [1, 2, 3];
inc(c, 0);
pp(c, 2);
return c.join(',');`,
      ],
      [
        "plain object receiver keeps string keys",
        `
var o = {};
set(o, 1, 'one');
set(o, '2', 'two');
return o['1'] + '|' + o[2] + '|' + Object.keys(o).join(',');`,
      ],
      [
        "deleted index is recreated",
        `
var d = [1, 2, 3];
delete d[1];
set(d, 1, 5);
return d.join(',') + '|' + Object.keys(d).join(',');`,
      ],
      [
        "created element has an all-true descriptor",
        `
var desc = [];
set(desc, 0, 101);
var dd = Object.getOwnPropertyDescriptor(desc, '0');
return dd.value + '' + dd.writable + dd.enumerable + dd.configurable;`,
      ],
      [
        "overwritten element keeps an all-true descriptor",
        `
var w = [1, 2];
set(w, 1, 7);
var wd = Object.getOwnPropertyDescriptor(w, '1');
return wd.value + '' + wd.writable + wd.enumerable + wd.configurable;`,
      ],
      [
        "non-extensible array still overwrites an existing element",
        `
var ne = [1, 2, 3];
Object.preventExtensions(ne);
set(ne, 0, 9);
return ne.join(',') + '|' + ne.length;`,
      ],
      [
        "untyped-param hot loop round-trips",
        `
var x = new Array(64);
var x0 = new Array(64);
for (var i = 0; i < 64; i++) {
    x[i] = 0;
    x0[i] = i;
}
var s = 0;
for (var k = 0; k < 640; k++) {
    var j = k & 63;
    set(x, j, x0[j] + 1.5);
    s += x[j];
}
return s;`,
      ],
      [
        "a sorted result of concat, with a tagged template in the program",
        `
(function (s) { return s; }) \`t\`;
function cat(n, r) { var a = n.concat(r); a.sort(); return a.join(','); }
return cat(['c', 'a', 'b'], ['e', 'd']);`,
      ],
      [
        "a result of concat, with a tagged template in the program",
        `
(function (s) { return s; }) \`t\`;
function st(n) { var a = n.concat([]); a[0] = 'z'; return a.join(','); }
return st(['x', 'y']);`,
      ],
      [
        "a match of a regular expression",
        `
(function (s) { return s; }) \`t\`;
function rx(s) { var m = /(a)(b)/.exec(s); m[1] = 'x'; return m[1] + m[2]; }
return rx('ab');`,
      ],
      [
        "a result of concat",
        `
function st2(n) { var a = n.concat([]); a[1] = 'q'; return a.join(','); }
return st2(['x', 'y']);`,
      ],
      [
        "a key that is no integer becomes a string",
        `
var o = {};
set(o, 1.5, 'x');
return Object.keys(o).join(',') + '|' + o['1.5'];`,
      ],
    ],
    CALLS,
  );
});
