// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8565 — DisposableStack on the Prepared path. The expected answers are written out from the specification, since
// node 22 has no DisposableStack; node 25 gives the same ones, except where a test says so.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 900_000;

const answers = (body: string, expected: string) => agreesWithNode(body, true, runnerOptions(), () => expected);
/** The name of what `f` throws, as source every program below shares. */
const THROWN = `function thrown(f) { try { f(); return "none"; } catch (e) { return e.name; } }\n`;

it(
  "is a constructor with its prototype's methods, getter and tag",
  async () =>
    answers(
      `${THROWN}var p = DisposableStack.prototype, s = new DisposableStack();
var d = Object.getOwnPropertyDescriptor(p, "disposed"), k = Object.getOwnPropertyDescriptor(p, Symbol.dispose);
var out = [typeof DisposableStack, DisposableStack.length, DisposableStack.name, p.constructor === DisposableStack,
  Object.getPrototypeOf(s) === p, Object.getPrototypeOf(p) === Object.prototype, s instanceof DisposableStack,
  p.use.length, p.adopt.length, p.defer.length, p.move.length, p.dispose.length, p.use.name, p.dispose.name,
  p[Symbol.dispose] === p.dispose, k.writable, k.enumerable, k.configurable, typeof d.get, d.set, d.get.name, d.enumerable,
  p[Symbol.toStringTag], Object.prototype.toString.call(s), Object.keys(s).length,
  thrown(function () { DisposableStack(); })].join();`,
      "function,0,DisposableStack,true,true,true,true,1,2,1,0,0,use,dispose,true,true,false,true,function,,get disposed," +
        "false,DisposableStack,[object DisposableStack],0,TypeError",
    ),
  SLOW,
);

it(
  "disposes use, defer and adopt in reverse, once, with their this and arguments",
  async () =>
    answers(
      `"use strict";
var log = [], s = new DisposableStack();
var r = { name: "r" };
r[Symbol.dispose] = function () { log.push("use:" + (this === r) + ":" + arguments.length + ":" + s.disposed); };
var used = s.use(r), nothing = [s.use(null), s.use(undefined)];
var deferred = s.defer(function () { log.push("defer:" + (this === undefined) + ":" + arguments.length); });
var adopted = s.adopt(7, function (v) { log.push("adopt:" + (this === undefined) + ":" + arguments.length + ":" + v); });
r[Symbol.dispose] = function () { log.push("late"); };
var before = s.disposed, result = s.dispose(), again = s.dispose();
var out = [used === r, nothing[0], nothing[1], deferred, adopted, before, s.disposed, result, again].join() + ";" + log.join();`,
      "true,,,,7,false,true,,;adopt:true:1:7,defer:true:0,use:true:0:true",
    ),
  SLOW,
);

it(
  "reads the dispose method once and refuses what cannot be disposed",
  async () =>
    answers(
      `${THROWN}var reads = 0, s = new DisposableStack(), other = new DisposableStack();
var getter = { get [Symbol.dispose]() { reads++; return function () {}; } };
s.use(getter); s.dispose();
function use(v) { return thrown(function () { other.use(v); }); }
function fn() {} fn[Symbol.dispose] = function () { reads += 10; };
other.use(fn);
var bad = {}; bad[Symbol.dispose] = 1; var nil = {}; nil[Symbol.dispose] = null;
var broken = { get [Symbol.dispose]() { throw new RangeError("x"); } };
var out = [reads, use({}), use(1), use("s"), use(true), use(bad), use(nil), use(broken), use(function () {}),
  thrown(function () { other.defer(1); }), thrown(function () { other.adopt(1); }),
  thrown(function () { DisposableStack.prototype.use.call({}, null); }),
  thrown(function () { DisposableStack.prototype.dispose.call(1); }),
  thrown(function () { return DisposableStack.prototype.disposed; }),
  thrown(function () { s.use(null); }), thrown(function () { s.defer(1); }), thrown(function () { s.adopt(1, 1); }),
  thrown(function () { s.move(); })];
other.dispose();
var log = [], again = new DisposableStack();
again.use({ get [Symbol.dispose]() { again.defer(function () { log.push("inner"); }); return function () { log.push("outer"); }; } });
again.dispose();
out = out.concat(reads, log).join();`,
      "1,TypeError,TypeError,TypeError,TypeError,TypeError,TypeError,RangeError,TypeError,TypeError,TypeError,TypeError," +
        "TypeError,TypeError,ReferenceError,ReferenceError,ReferenceError,ReferenceError,11,outer,inner",
    ),
  SLOW,
);

it(
  "moves its resources and disposes another stack as a resource",
  async () =>
    answers(
      `var log = [], a = new DisposableStack();
a.defer(function () { log.push("first"); });
a.defer(function () { log.push("second"); });
var b = a.move(), moved = [a.disposed, b.disposed, b !== a, b instanceof DisposableStack, log.length];
a.dispose();
var outer = new DisposableStack();
outer.defer(function () { log.push("outer"); });
outer.use(b);
outer.defer(function () { log.push("last"); });
outer[Symbol.dispose]();
var dispose = outer.dispose, c = new DisposableStack();
c.defer(function () { log.push("by value"); });
dispose.call(c);
var out = moved.concat(b.disposed, c.disposed).join() + ";" + log.join();`,
      "true,false,true,true,0,true,true;last,second,first,outer,by value",
    ),
  SLOW,
);

it(
  "throws one error as it is and chains several into SuppressedErrors",
  async () =>
    answers(
      `function run(errors) {
  var s = new DisposableStack(), ran = 0;
  errors.forEach(function (e) { s.defer(function () { ran++; throw e; }); s.defer(function () { ran++; }); });
  try { s.dispose(); } catch (e) { return [e, ran, s.disposed]; }
  return [];
}
var one = {}, two = {}, single = run([one]), nothing = run([undefined]), chain = run([one, two, 3]), e = chain[0];
var out = [single[0] === one, single[1], single[2], nothing[0], nothing[1], chain[1], e instanceof SuppressedError, e.message, e.error === one, e.suppressed instanceof SuppressedError, e.suppressed.error === two,
  e.suppressed.suppressed].join();`,
      "true,2,true,,2,6,true,An error was suppressed during disposal,true,true,true,3",
    ),
  SLOW,
);

it(
  "is a parent class whose `move` makes a plain stack",
  async () =>
    answers(
      `var log = [];
class Stack extends DisposableStack { extra() { return 1; } }
var s = new Stack();
s.defer(function () { log.push("deferred"); });
var made = [s instanceof Stack, s.extra(), s.disposed], moved = s.move();
moved.dispose();
var out = made.concat(moved instanceof Stack, moved instanceof DisposableStack, s.disposed, log).join();`,
      "true,1,false,false,true,true,deferred",
    ),
  SLOW,
);

it(
  "adds to the capability a call began with: a getter that moves the stack leaves it with the new one (node 25 loses it)",
  async () =>
    answers(
      `var log = [], a = new DisposableStack(), b, c = new DisposableStack();
a.defer(function () { log.push("first"); });
a.use({ get [Symbol.dispose]() { b = a.move(); b.defer(function () { log.push("second"); }); return function () { log.push("moved"); }; } });
var states = [a.disposed, b.disposed];
b.dispose();
c.use({ get [Symbol.dispose]() { c.dispose(); return function () { log.push("lost"); }; } });
c.dispose();
var out = states.concat(log).join();`,
      "true,false,moved,second,first",
    ),
  SLOW,
);
