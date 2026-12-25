// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9202) Classes that extend a built-in taken from a list, and `Proxy`, which has no `prototype`.
import { afterEach, describe, it, vi } from "vitest";
import type { Test262CompileOptions } from "../src/test262/test262-prepared-entry.js";
import { abortsAtRunTime, agreesWithNode, preparedOptions, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const options: Test262CompileOptions = { ...preparedOptions(), skipSemanticDiagnostics: true };

describe("#9202 — built-ins as a class's heritage", { timeout: 240_000 }, () => {
  it("makes the errors of a list, one of which iterates its message", () =>
    agreesWithNode(
      `
      var errors = [RangeError, TypeError, AggregateError], log = [];
      for (var i = 0; i < errors.length; i++) {
        var Base = errors[i];
        var Sub = class extends Base {};
        var e = new Sub("msg");
        log.push(typeof e.stack, e instanceof Base, Object.getPrototypeOf(e) === Sub.prototype, e.message, e.errors);
      }
      var Assigned;
      Assigned = errors[0];
      class A extends Assigned {}
      log.push(new A("a").message);
      var mixin = (Base) => class extends Base {};
      log.push(new (mixin(AggregateError))("ab").errors);
      var out = log.join();`,
      true,
      options,
    ));

  it("makes the collections and arrays a for-of names", () =>
    agreesWithNode(
      `
      var log = [];
      for (const Base of [Map, Set, Array]) {
        class S extends Base { own() { return 1; } }
        const s = new S();
        log.push(s instanceof Base, s.own());
      }
      var out = log.join();`,
      true,
      options,
    ));

  it("throws for Proxy until the program gives it a prototype", () =>
    agreesWithNode(
      `
      var log = [], Alias = Proxy;
      try { (class extends Proxy {}); } catch (e) { log.push(e.name); }
      try { (class extends Alias {}); } catch (e) { log.push(e.name); }
      Proxy.prototype = { z: 1 };
      class Q extends Proxy { constructor() { return {}; } }
      log.push(Q.prototype.z, typeof new Q());
      var out = log.join();`,
      true,
      options,
    ));

  it("aborts at super() of a Proxy that the program gave a prototype", () =>
    abortsAtRunTime(
      "Proxy.prototype = {}; class P extends Proxy {} var out = String(new P({}, {}));",
      runnerOptions(),
      "super() of a realm built-in constructor no class names as its heritage",
    ));
});
