// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itCompletesAsNode } from "./helpers/answers-as-node.js";

/** Each script throws when something is wrong. */
const SCRIPTS = {
  "define, then an own read": `var o = {}; Object.defineProperty(o, 'p', { value: 1 }); if (o.p !== 1) { throw "p"; }`,
  "parenthesized own read": `var o = {}; Object.defineProperty(o, 'p', { value: 1 }); if ((o).p !== 1) { throw "p"; }`,
  "non-writable write is ignored": `var o = {}; Object.defineProperty(o, 'p', { value: 1 }); o.p = 2; if (o.p !== 1) { throw "p"; }`,
  "non-configurable redefine throws TypeError": `var o = {}; Object.defineProperty(o, 'p', { value: 1 }); try { Object.defineProperty(o, 'p', { value: 2 }); throw "no"; } catch (e) { if (!(e instanceof TypeError)) { throw "type"; } }`,
  hasOwnProperty: `var o = {}; Object.defineProperty(o, 'p', { value: 1 }); if (!o.hasOwnProperty('p') || o.hasOwnProperty('toString')) { throw "own"; }`,
  propertyIsEnumerable: `var o = {}; Object.defineProperty(o, 'p', { value: 1 }); Object.defineProperty(o, 'e', { value: 1, enumerable: true }); if (o.propertyIsEnumerable('p') || !o.propertyIsEnumerable('e')) { throw "enum"; }`,
  "own-property result stored": `var o = {}; Object.defineProperty(o, 'p', { value: 1 }); var b = o.hasOwnProperty('p'); if (b !== true) { throw "b"; }`,
  typeof: `var o = {}; if (typeof o !== 'object') { throw "typeof"; }`,
  "read before the declaration runs": `if (o !== undefined) { throw "hoist"; } var o = {};`,
  "parenthesized inherited toString read, probed": `var o = {}; if ((o).toString === undefined) { throw "inherited"; } var probe = o.hasOwnProperty("zz");`,
  "aliased inherited toString read, probed": `var o = {}; var p = o; if (p.toString === undefined) { throw "alias"; } var probe = o.hasOwnProperty("zz");`,
  "element read through a string var, probed": `var o = {}; Object.defineProperty(o, 'p', { value: 1 }); var k = 'p'; if (o[k] !== 1) { throw "elem"; } var probe = o.hasOwnProperty("zz");`,
  "inherited method read": `var o = {}; if (o.hasOwnProperty !== Object.prototype.hasOwnProperty) { throw "inherited"; }`,
  "parenthesized inherited read": `var o = {}; if ((o).valueOf === undefined) { throw "inherited"; }`,
  "parenthesized loose equality": `var o = {}; if ((o) == null) { throw "null"; }`,
  alias: `var o = {}; var p = o; if (p.valueOf === undefined) { throw "alias"; }`,
  reassigned: `var o = {}; o = 5; if (o !== 5) { throw "w"; }`,
  "array destructuring write": `var o = {}; [o] = [5]; if (o !== 5) { throw "w"; }`,
  "object destructuring write": `var o = {}; ({ a: o } = { a: 5 }); if (o !== 5) { throw "w"; }`,
  "parenthesized write": `var o = {}; (o) = 5; if (o !== 5) { throw "w"; }`,
  "for-of destructuring head": `var o = {}; var xs = [[5]]; for ([o] of xs) { } if (o !== 5) { throw "w"; }`,
  "this.o write": `var o = {}; this.o = { p: 1 }; if (o.p !== 1) { throw "w"; }`,
  "eval in the file": `var o = {}; eval(""); if (o.p !== undefined) { throw "eval"; }`,
  "Object.setPrototypeOf on the binding": `var o = {}; Object.setPrototypeOf(o, { p: 1 }); if (o.p !== 1) { throw "proto"; }`,
  "ToPropertyKey-running key": `var o = {}; Object.defineProperty(o, 'p', { value: 1 }); if (!o.hasOwnProperty({ toString: function () { return 'p'; } })) { throw "key"; }`,
  "shadowing parameter": `var o = {}; Object.defineProperty(o, 'p', { value: 1 }); function f(o) { return o.p; } if (f({ p: 2 }) !== 2) { throw "shadow"; }`,
  "element destructuring target": `"use strict"; var o = {}; Object.defineProperty(o, 'b', { value: 1 }); try { [o.b] = [11]; throw "no"; } catch (e) { if (!(e instanceof TypeError)) { throw "type"; } }`,
  "member write in a nested closure": `"use strict"; var o = {}; Object.defineProperty(o, 'b', { writable: false }); var threw = false; (function () { try { o.b = 11; } catch (e) { threw = e instanceof TypeError; } })(); if (!threw) { throw "strict"; }`,
  "replaced hasOwnProperty": `var o = {}; Object.prototype.hasOwnProperty = function () { return true; }; if (!o.hasOwnProperty('zz')) { throw "override"; }`,
  "own hasOwnProperty under a computed key": `var o = {}; Object.defineProperty(o, "has" + "OwnProperty", { value: function () { return true; } }); function f() { return o.hasOwnProperty("z"); } if (!f()) { throw "x"; }`,
  "Object.assign from parsed JSON": `var o = {}; Object.assign(o, JSON.parse('{"hasOwnProperty": 1}')); if (typeof o.hasOwnProperty !== "number") { throw "x"; }`,
  "passed to a function that writes a computed key": `var o = {}; function g(x, k) { x[k] = function () { return true; }; } g(o, "has" + "OwnProperty"); if (!o.hasOwnProperty("z")) { throw "x"; }`,
  "method call on the binding": `var o = {}; Object.defineProperty(o, "p", { value: 1 }); o.m = function () { this["has" + "OwnProperty"] = function () { return true; }; }; o.m(); function f() { return o.hasOwnProperty("z"); } if (!f()) { throw "x"; }`,
  "claims a define from a top-level function, and that function too": `var o = {}; function f() { Object.defineProperty(o, 'q', { value: 2 }); } f(); if (o.q !== 2) { throw "q"; }`,
  "a define before the declaration runs throws the spec's TypeError": `function f() { Object.defineProperty(o, 'q', { value: 2 }); } try { f(); throw "no"; } catch (e) { if (!(e instanceof TypeError)) { throw "type"; } } var o = {};`,
  "refuses an accessor descriptor at select": `var o = {}; Object.defineProperty(o, 'p', { get: function () { return 1; } }); if (o.p !== 1) { throw "acc"; }`,
};

describe("#7335 standalone dynamic-home open object", () => {
  itCompletesAsNode(SCRIPTS);
});
