// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9733) Forms of classes and evals that the Prepared path serves as other source: a class whose name the program
// writes, an auto-accessor with a computed key, and an eval in an eval's text.
import { it } from "vitest";
import { prints, printsAsNode } from "./helpers/prepared-print-agreement.js";

it("#9733 a class sees its own name after the program wrote the other one", () =>
  printsAsNode(`
    class C { static s = 1; own() { return C; } field = C; static make() { return new C(); } }
    const D = C;
    C = 7;
    print(C);
    print(new D().own() === D && new D().field === D && D.make() instanceof D);
    print(D.name + String(D).slice(0, 9));
    { class B { get() { return B; } } const kept = B; B = 1; print(B + String(new kept().get() === kept)); }
    try { class E { static x = (E = 1); } } catch (e) { print(e instanceof TypeError); }
    try { late; class late { m() { return late; } } late = 1; } catch (e) { print(e instanceof ReferenceError); }`));

it("#9733 an auto-accessor may have a computed key that is a primitive value's name", () =>
  prints(
    `
    const text = "a b", number = 3, symbol = Symbol("s");
    class C { accessor [text] = 1; accessor [number] = 2; static accessor [symbol] = 4; }
    const c = new C(); c[text]++; C[symbol]++;
    print([c["a b"], c[3], C[symbol]].join());
    print(Object.getOwnPropertyDescriptor(C, symbol).get.name);`,
    ["2,2,5", "get [s]"],
  ));

it("#9733 an eval in an eval's text may name what the outer one may", () =>
  printsAsNode(`
    class A { constructor() { this.made = 1; } m() { return 2; } }
    class B extends A {
      constructor() { (() => eval("eval('super()')"))(); }
      m() { return eval("eval('super.m()')"); }
    }
    print(new B().made);
    print(new B().m());
    function F() { return eval("eval('new.target')"); }
    print(new F() instanceof F && F() === undefined);
    function plain() { try { eval("eval('super.m()')"); } catch (e) { return e instanceof SyntaxError; } }
    print(plain());
    function own() { try { return eval("(function () { return eval('new.target') === undefined; })()"); } catch (e) { return e; } }
    print(own());`));

it("#9733 an eval's text may declare private names, once each", () =>
  printsAsNode(`
    print(eval("(class { #x = 3; static read(o) { return o.#x; } })").name === "");
    try { eval("class C { #x; #x; }"); } catch (e) { print(e instanceof SyntaxError); }
    try { eval("o.#x"); } catch (e) { print(e instanceof SyntaxError); }`));
