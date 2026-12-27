// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#6968) `P.prototype = { ... }` for a constructor that another function made: its instances get that prototype.
import { describe } from "vitest";
import { scriptRowsAgreeWithNode } from "./helpers/script-rows.js";

describe("#6968: a prototype that is an object literal", () => {
  scriptRowsAgreeWithNode([
    [
      "a literal",
      `
function create() { return function () { this.y = 1; }; }
var P = create();
P.prototype = { init: function () { return 5; } };
var p = new P();
return (Object.getPrototypeOf(p) === P.prototype ? 1 : 0) + (p.init ? 10 : 0) + (Object.getPrototypeOf(p) === Object.prototype ? 100 : 0);`,
    ],
    [
      "a variable that holds a literal",
      `
var X = { init: function () { return 5; } };
function create() { return function () { this.y = 1; }; }
var P = create();
P.prototype = X;
var p = new P();
return (Object.getPrototypeOf(p) === P.prototype ? 1 : 0) + (p.init ? 10 : 0) + (Object.getPrototypeOf(p) === Object.prototype ? 100 : 0) + (Object.getPrototypeOf(p) === X ? 1000 : 0);`,
    ],
    [
      "a literal in parentheses, whose method sees the instance",
      `
function create() { return function () { this.y = 1; }; }
var P = create();
P.prototype = ({ k: 3, init: function () { return this.y + this.k; } });
var p = new P();
return p.init() * 100 + (Object.getPrototypeOf(p) === P.prototype ? 1 : 0) + (p.init ? 10 : 0) + (Object.getPrototypeOf(p) === Object.prototype ? 100 : 0);`,
    ],
    [
      "instances share the one prototype object; own writes shadow it",
      `
function create() { return function () { this.y = 1; }; }
var P = create();
P.prototype = { v: 1 };
var a = new P(), b = new P();
a.v = 7;
return (Object.getPrototypeOf(a) === Object.getPrototypeOf(b) ? 1 : 0) + a.v * 10 + b.v * 100 + P.prototype.v * 1000;`,
    ],
    [
      "a declared constructor",
      `
var X = { init: function () { return 5; } };
function P() { this.y = 1; }
P.prototype = X;
var p = new P();
return (Object.getPrototypeOf(p) === P.prototype ? 1 : 0) + (p.init ? 10 : 0) + (Object.getPrototypeOf(p) === Object.prototype ? 100 : 0);`,
    ],
    [
      "a constructor in a variable",
      `
var X = { init: function () { return 5; } };
var P = function () { this.y = 1; };
P.prototype = X;
var p = new P();
return (Object.getPrototypeOf(p) === P.prototype ? 1 : 0) + (p.init ? 10 : 0) + (Object.getPrototypeOf(p) === Object.prototype ? 100 : 0);`,
    ],
    [
      "Object.create(literal)",
      `
var X = { init: function () { return 5; } };
var o = Object.create(X);
return (Object.getPrototypeOf(o) === X ? 1 : 0) + (o.init ? 10 : 0) + (Object.getPrototypeOf(o) === Object.prototype ? 100 : 0);`,
    ],
    [
      "a prototype made by Object.create",
      `
var X = Object.create(Object.prototype);
X.init = function () { return 5; };
function create() { return function () { this.y = 1; }; }
var P = create();
P.prototype = X;
var p = new P();
return (Object.getPrototypeOf(p) === P.prototype ? 1 : 0) + (p.init ? 10 : 0) + (Object.getPrototypeOf(p) === Object.prototype ? 100 : 0);`,
    ],
  ]);
});
