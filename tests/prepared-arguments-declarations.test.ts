// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#7952) A function declaration whose body never names its formals builds its own arguments object at entry, as a
// function expression does (#7929): its `callee` is the declaration's function object, and a direct call of the name
// publishes the arguments beyond its formals.
import { afterEach, expect, it, vi } from "vitest";
import { abortBodies, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());
const SLOW = 240_000;
const agrees = (source: string) => agreesWithNode(source, true, runnerOptions());

it(
  "holds the arguments of a direct call: fewer than, as many as and more than the formals",
  () =>
    agrees(`
    function f(a, b) { return arguments; }
    function show(args) { var s = args.length + ":"; for (var i = 0; i < args.length; i++) s += args[i] + ","; return s; }
    var out = [show(f()), show(f(1)), show(f(1, 2)), show(f(1, undefined, "x", true)),
      Object.prototype.toString.call(f()), f(1).hasOwnProperty("1")].join("|");
  `),
  SLOW,
);

it(
  "names the declaration's function object as callee, a strict one's by the throwing accessor",
  () =>
    agrees(`
    function sloppy() { return arguments.callee; }
    function strict() { "use strict"; return Object.getOwnPropertyDescriptor(arguments, "callee"); }
    function calleeThrows() { "use strict"; try { return arguments.callee; } catch (e) { return e instanceof TypeError; } }
    var d = strict(1);
    var out = [sloppy() === sloppy, sloppy(1, 2) === sloppy, typeof d.get, d.get === d.set, calleeThrows()].join("|");
  `),
  SLOW,
);

it(
  "holds the arguments of a call through the function object: call, apply, new and a method",
  () =>
    agrees(`
    function join() { return Array.prototype.join.call(arguments, "-"); }
    function Made() { this.joined = Array.prototype.join.call(arguments, "+"); }
    var o = { m: join };
    var out = [join.call(null, 1, 2), join.apply(null, [3, 4, 5]), new Made("", 1, 2).joined, o.m("a", "b")].join("|");
  `),
  SLOW,
);

it(
  "serves a declaration inside a function, whose callee is that evaluation's function object",
  () =>
    agrees(`
    function outer() {
      function inner(a) { return arguments; }
      var r = inner(1, 2);
      return [r.length, r[1], r.callee === inner].join();
    }
    function computed() { function n() { var i = 1; return arguments[i]; } return n(1, 7); }
    var out = outer() + "|" + computed();
  `),
  SLOW,
);

it(
  "takes writes and definitions as an ordinary object does",
  () =>
    agrees(`
    function f(a) { arguments[0] = 3; arguments[1]++; Object.defineProperty(arguments, "2", { value: 9 }); return arguments; }
    var r = f(1, 7);
    var out = [r[0], r[1], r[2], r.length, Object.keys(r).join()].join("|");
  `),
  SLOW,
);

it(
  "keeps the refusal of a body that names a formal, and of a binding an assignment replaces",
  async () => {
    expect(
      await abortBodies(
        "function named(a) { return [a, arguments]; } function f() { return arguments.callee; }" +
          " var keep = [named, f]; f = null;",
        runnerOptions(),
      ),
    ).toEqual([
      "named: ir/from-ast: arguments object beyond arguments.length (named)",
      "f: function declaration 'f' read as a value by its own arguments object needs a home no assignment writes",
    ]);
  },
  SLOW,
);
