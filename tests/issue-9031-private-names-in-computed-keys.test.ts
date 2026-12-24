// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9031 — a private name in the computed key of a class element: one of a class around it, and one of the class itself,
// whose record exists before its elements are evaluated and which no object has yet.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const PROGRAM = `
function attempt(f) { try { return String(f()); } catch (e) { return e.name; } }
class Outer {
  #x; static #s = 7;
  constructor(x) { this.#x = x; }
  make() {
    var self = this;
    class Inner {
      [this.#x + "1"]() { return "m" + Outer.#s; }
      static [self.#x + "2"] = #x in self;
      get [\`\${this.#x}3\`]() { return this.constructor.name; }
    }
    return [Object.getOwnPropertyNames(Inner.prototype).join(), Inner[this.#x + "2"], new Inner()[this.#x + "1"](), new Inner()[this.#x + "3"]].join();
  }
  static bare() { return class { [Outer.#s] = 1; }; }
}
var made = [];
var out = [
  attempt(function () { return new Outer("k").make(); }),
  attempt(function () { return Object.keys(new (Outer.bare())()); }),
  attempt(function () { class C { #f; [{}.#f] = 1; } }),
  attempt(function () { class C { #m() {} [this.#m()] = 1; } }),
  attempt(function () { class C { get #a() { return 1; } [({}).#a]() {} } }),
  attempt(function () { class C { set #a(v) {} static [({}).#a = made.push("rhs")]() {} } }),
  attempt(function () { class C { #f; static [#f in {}] = 1; } return C.false; }),
  attempt(function () { class C { #f; [#f in 1]() {} } }),
  attempt(function () {
    var before;
    function make() { return class { #f = 1; static [before === undefined ? "first" : #f in before] = 1; read() { return #f in this; } }; }
    var A = make(); before = new A(); var B = make();
    return [Object.keys(A), Object.keys(B), before.read(), new B().read()].join();
  }),
  attempt(function () { var n = 0; class C { #f; static [n = n + 1] = 1; static [(#f in {}, n = n + 1)] = 2; } return n + "," + Object.keys(C); }),
  made.join()
].join("|");`;

it("reads a private name in a computed class key", () => agreesWithNode(PROGRAM, true, runnerOptions()), 60_000);
