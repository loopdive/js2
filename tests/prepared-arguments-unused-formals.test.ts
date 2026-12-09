// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#7929) A function expression whose formals its body never names builds its own arguments object at entry: the
// parameter map of a sloppy function aliases nothing the program can observe.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());
const agrees = (source: string) => agreesWithNode(source, true, runnerOptions());

it("holds the passed arguments, fewer than, as many as and more than the formals", () =>
  agrees(`
    var f = function (a, b, c) { return arguments; };
    var show = function (args) { var s = args.length + ":"; for (var i = 0; i < args.length; i++) s += args[i] + ","; return s; };
    var none = f(), one = f(1), three = f(1, 2, 3), five = f(1, undefined, 3, 4, 5);
    var out = [show(none), show(one), show(three), show(five), Object.prototype.hasOwnProperty.call(one, "1")].join("|");
  `));

it("is an ordinary object to the descriptor and property operations, sloppy and strict", () =>
  agrees(`
    var sloppy = function (a) { return arguments; };
    var strict = function (a) { "use strict"; return arguments; };
    var s = sloppy(1, 2), t = strict(1);
    Object.defineProperty(s, "0", { value: 10, writable: false });
    var d = Object.getOwnPropertyDescriptor(s, "0"), c = Object.getOwnPropertyDescriptor(t, "callee");
    var out = [s[0], d.writable, Object.getOwnPropertyDescriptor(s, "callee").value === sloppy, typeof c.get,
      Object.prototype.toString.call(t), Object.keys(s).join()].join("|");
  `));

it("serves as a descriptor field and an apply list", () =>
  agrees(`
    var func = function (a, b, c) { return arguments; };
    var obj = {};
    Object.defineProperties(obj, { p: { writable: func(1, true, "a"), value: 1 } });
    obj.p = "w";
    var sum = function (x, y) { return x + y; };
    var pass = function (u, v) { return sum.apply(null, arguments); };
    var out = obj.p + "|" + pass(2, 3);
  `));
