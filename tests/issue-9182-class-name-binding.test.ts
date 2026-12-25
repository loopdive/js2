// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9182) The name of a class inside its own definition, and a class declaration's name that the program writes.
import { afterEach, describe, expect, it, vi } from "vitest";
import { compile, type Test262CompileOptions } from "../src/test262/test262-prepared-entry.js";
import { agreesWithNode, preparedOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const options: Test262CompileOptions = { ...preparedOptions(), skipSemanticDiagnostics: true };

describe("#9182 — the binding of a class's name", { timeout: 240_000 }, () => {
  it("is not initialized while the definition of a nested class runs", () =>
    agreesWithNode(
      `
      var log=[]; function e(f){ try { return String(f()); } catch (x) { return x.name; } }
      log.push(e(function(){ class x extends x {} }), e(function(){ var x = (class x extends x {}); }), e(function(){ (class x extends (x) {}); }));
      log.push(e(function(){ class x { [x.name](){} } }), e(function(){ class x { static [(() => x)()] = 1 } }));
      log.push(e(function(){ var g; class x { [(g = () => x, "m")]() { return x; } static s = g() === x; } return x.s + "," + (g() === x) + "," + (new x().m() === x); }));
      log.push(e(function(){ var g; try { class x extends (g = () => x, null.y) {} } catch (_) {} return g(); }));
      log.push(e(function(){ var y; class x extends (typeof x) {} }));
      log.push(e(function(){ var K = class x { [(function(){ x = 1; })()]() {} }; }));
      log.push(e(function(){ var r = []; for (var i = 0; i < 2; i++) { let g; class x { [(g = () => x, "a" + i)]() {} } r.push(g); } return r[0]() !== r[1]() && "a0" in r[0]().prototype; }));
      log.push(e(function(){ function* gen(){ class x { [(yield () => x)]() {} } yield x; } var it = gen(); var g = it.next().value; var a = e(g); it.next("k"); return a + typeof g(); }));
      var out=log.join(" | ");`,
      true,
      options,
    ));

  it("is written by a program that names the class outside it", () =>
    agreesWithNode(
      `
      var log=[]; class A {} A = 5; log.push(A);
      class B { m(){ return 1; } } var b = new B(); B = 7; log.push(B, b.m()); 
      var C = class { m(){ return 2; } }; var c = new C(); C = class { m(){ return 3; } }; log.push(c.m(), new C().m());
      var D = class D2 { m(){ return D2; } }; var d = new D(); D = 1; log.push(typeof d.m(), D);
      function f(){ class E { m(){ return 4; } } var e = new E(); E = function(){ this.z = 1; }; log.push(e.m(), new E().z); }
      f(); function mk(){ return new G(); } class G { constructor(){ this.q = 1; } } log.push(mk().q); G = function(){ this.q = 2; }; log.push(mk().q, G.length);
      class I { toString() { return "own"; } } I = function () {}; log.push(new I().toString());
      class J { static toString() { return "own"; } } J = {}; log.push(J.toString());
      class H { static s(){ return 1; } } H = { s(){ return 2; } }; log.push(H.s());
      var out=log.join(" | ");`,
      true,
      options,
    ));

  it("keeps the class its successor extends", () =>
    agreesWithNode(
      `
      class P { m(){ return 1; } } P = class Q extends P { m(){ return super.m() + 10; } }; var out=[new P().m(), P.name].join();`,
      true,
      options,
    ));

  // Not node's answer: TypeScript's down-level output does not test the binding.
  it("is not initialized for the elements a decorator calls", () =>
    agreesWithNode(
      `
      var name;
      (function () { try { class C { @((v) => { v(); }) m() { return C; } } } catch (e) { name = e.name; } })();
      var out = name;`,
      true,
      options,
      () => "ReferenceError",
    ));

  it.each([
    ["a class that reads its written name", "class C { m() { return C; } } C = 1;", "whose binding the program writes"],
    ["a class its own decorator names", "@(() => () => C) class C {}", "named by its own decorator"],
    ["a class expression its own decorator names", "var D = @(() => C) class C {};", "named by its own decorator"],
  ])("refuses %s by name", async (_label, source, named) => {
    const result = await compile(source, options, undefined, "refuse");
    expect(result.success).toBe(false);
    expect(result.errors.map(({ message }) => message).join()).toContain(named);
  });
});
