// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9080) match and search ask the pattern for its own Symbol.match and Symbol.search.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const PROGRAM = `
var out = [];
function thrown(f) { try { return String(f()); } catch (e) { return e.constructor.name; } }
var log = [];
var own = { toString: function () { log.push('ts'); return 'x'; } };
own[Symbol.match] = function (s) { log.push(this === own, s, arguments.length); return 'M'; };
own[Symbol.search] = function (s) { log.push(this === own, s, arguments.length); return 'S'; };
out.push('abc'.match(own) + 'abc'.search(own) + log.join());
out.push('a1b2'.match(/\\d/g).join() + 'a1b2'.match(/\\d/).index + 'a1b2'.search(/\\d/));
out.push('a1b2'.match('1')[0] + 'a1b2'.search('b') + 'x'.search());
var nul = { toString: function () { return 'b'; } }; nul[Symbol.match] = null; nul[Symbol.search] = undefined;
out.push('a1b2'.match(nul).index + ',' + 'a1b2'.search(nul));
out.push(thrown(function () { var o = {}; o[Symbol.match] = 1; return 'a'.match(o); }));
out.push(thrown(function () { var o = {}; Object.defineProperty(o, Symbol.search, { get: function () { throw new RangeError('g'); } }); return 'a'.search(o); }));
var om = RegExp.prototype[Symbol.match];
RegExp.prototype[Symbol.match] = function (s) { return 'R' + this.source + s; };
out.push('a1b2'.match('1') + 'zz'.match(/q/));
RegExp.prototype[Symbol.match] = om;
var r = /b/; r[Symbol.search] = function () { return 77; };
out.push('ab'.search(r));
out.push(thrown(function () { return String.prototype.match.call(null, own); }));
out.push('a,b'.match(',').index);
out.push(thrown(function () { return String.prototype.search.call(undefined, own); }));
function step(name, value) { return { toString: function () { log.push(name); return value; } }; }
var asked = step('pattern', 'b');
['match', 'search', 'matchAll'].forEach(function (method) {
  Object.defineProperty(asked, Symbol[method], { get: function () { log.push(method); } });
  log = [];
  var answer = String.prototype[method].call(step('receiver', 'ab'), asked);
  out.push(log.join() + (method === 'matchAll' ? Array.from(answer).length : answer));
});
var every = {}; every[Symbol.matchAll] = function (s) { return 'A' + s + arguments.length; };
out.push('ab'.matchAll(every) + Array.from('a1b2'.matchAll('[0-9]')).join() + thrown(function () { return 'a'.matchAll(/a/); }));
out.push('null'.match(null)[0] + 'xnull'.search(null));
RegExp.prototype[Symbol.search] = undefined;
out.push(thrown(function () { return 'a'.search('a'); }));
out = out.map(String).join("|");`;

it(
  "the pattern's method answers, else that of a RegExp made of it",
  () => agreesWithNode(PROGRAM, true, runnerOptions()),
  600_000,
);
