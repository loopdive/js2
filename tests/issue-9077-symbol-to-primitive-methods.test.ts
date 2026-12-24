// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9077) Date.prototype[Symbol.toPrimitive] and Symbol.prototype[Symbol.toPrimitive] as functions.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

// The programs run in this process too, where one deletes the two methods.
const HOST_METHODS = [Date.prototype, Symbol.prototype].map(
  (owner) => [owner, Object.getOwnPropertyDescriptor(owner, Symbol.toPrimitive)!] as const,
);
afterEach(() => {
  vi.restoreAllMocks();
  for (const [owner, method] of HOST_METHODS) Object.defineProperty(owner, Symbol.toPrimitive, method);
});

const PROGRAM = `
var out = [];
function thrown(f) { try { return String(f()); } catch (e) { return e.constructor.name; } }
var tp = Date.prototype[Symbol.toPrimitive];
var obj = { valueOf: function () { return {}; }, toString: function () { return 'ts'; } };
out.push(tp.call(obj, 'number'));
out.push(tp.name + tp.length + typeof tp);
out.push(thrown(function () { return tp.call(obj, 'x'); }));
out.push(thrown(function () { return tp.call(obj); }));
out.push(thrown(function () { return tp.call(5, 'number'); }));
out.push(thrown(function () { return tp.call(undefined, 'number'); }));
out.push(thrown(function () { return tp.call({ valueOf: 1, toString: null }, 'number'); }));
out.push(tp.call({ valueOf: function () { return 3; }, toString: function () { return 'ts'; } }, 'number') + 1);
out.push(tp.call({ valueOf: function () { return 3; }, toString: function () { return 'ts'; } }, 'default') + 1);
out.push(JSON.stringify(Object.getOwnPropertyDescriptor(Date.prototype, Symbol.toPrimitive)));
var d = new Date(0);
out.push(d[Symbol.toPrimitive]('number'));
out.push(typeof (d + 1));
out.push(d * 1);
var od = Object.create(Date.prototype); od.toString = function () { return 'od'; }; od.valueOf = function () { return 7; };
out.push(od + 1);
out.push(od * 1);
var sp = Symbol.prototype[Symbol.toPrimitive];
var s = Symbol('a');
out.push(sp.name + sp.length);
out.push(sp.call(s) === s);
out.push(Object(s)[Symbol.toPrimitive]() === s);
out.push(thrown(function () { return sp.call({}); }));
out.push(Object(s) == s);
out.push(thrown(function () { return Object(s) + ''; }));
out.push(JSON.stringify(Object.getOwnPropertyDescriptor(Symbol.prototype, Symbol.toPrimitive)));
out.push(tp.call(function f() {}, 'number').indexOf('function'));
out = out.map(String).join("|");`;

it(
  "the two methods answer, convert and describe as node's",
  () => agreesWithNode(PROGRAM, true, runnerOptions()),
  600_000,
);

const REPLACED = `
var out = [];
var method = Date.prototype[Symbol.toPrimitive];
var d = new Date(0); d.toString = function () { return "S"; }; d.valueOf = function () { return 7; };
var o = Object(Symbol("q"));
out.push([d + 1, d == 7, d * 2, String(d)].join());
out.push(["default", "string", "number"].map(function (hint) { return method.call(d, hint); }).join());
Object.defineProperty(d, Symbol.toPrimitive, { value: undefined, configurable: true });
out.push([d + 1, d == 7].join());
delete d[Symbol.toPrimitive];
Object.defineProperty(Date.prototype, Symbol.toPrimitive, { value: function (hint) { return hint + "!"; } });
out.push([d + 1, d * 1, String(d)].join());
out.push(delete Date.prototype[Symbol.toPrimitive]);
out.push([d + 1, d == 7, String(d)].join());
delete Symbol.prototype[Symbol.toPrimitive];
out.push(o == o.valueOf());
out = out.map(String).join("|");`;

const LISTED = `
var out = [];
var key = Reflect.ownKeys(Date.prototype).pop();
var d = new Date(0); d.toString = function () { return "S"; }; d.valueOf = function () { return 7; };
out.push(String(key), d + 1, d == 7, d - 1);
out = out.map(String).join("|");`;

it.each([
  ["a method the program shadows, replaces or deletes", REPLACED],
  ["a program that only lists the keys", LISTED],
])(
  "a conversion asks the method there is: %s",
  (_, program) => agreesWithNode(program, true, runnerOptions()),
  600_000,
);
