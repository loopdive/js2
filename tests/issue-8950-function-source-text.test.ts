// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8950 — every kind of function answers its text: a class, a method, an accessor and a generator their own, a bound
// function the NativeFunction text; and a program that derives a class still converts its objects.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

const HEAD = `var out = ""; function add(v) { out += String(v) + "|"; }
function own(o, key) { return Object.getOwnPropertyDescriptor(o, key); }
`;
const agrees = async (body: string) => {
  await yieldToRpc();
  await agreesWithNode(HEAD + body, true, runnerOptions(), freshRealmOut);
};
const TIMEOUT = 60_000;

it(
  "keeps the text of classes, methods, accessors and generators",
  async () => {
    await agrees(`
class A { constructor(a) { this.a = a; } }
class B /* b */ extends A {
  static async m(x) { return x; }
  static /* outside */ y() {}
  /* before */ get x() { return 1; } /* after */
  static set z(v) {}
  *[ "a" + "b" ]() {}
  static static() {}
  #p() {}
  q() { return this.#p; }
}
add(A); add(A + ""); add(A.toString()); add(\`\${B}\`); add(B + "");
add(B.m); add(B.y); add(B.static); add(own(B.prototype, "x").get); add(own(B, "z").set); add(B.prototype.ab);
add(new B().q());
var o = { f() {}, async *g(a, b) {}, get h() { return 1; }, ["k" + 1]() {}, a: class {}, b: (a) => a };
add(o.f); add(o.g); add(own(o, "h").get); add(o.k1); add(o.a); add(o.b);
function* gen() {} async function* agen() {}
add(gen); add(agen);`);
  },
  TIMEOUT,
);

it(
  "answers the text of a built-in for a bound function",
  async () => {
    await agrees(`
var native = /^function [^(]*\\(\\) \\{ \\[native code\\] \\}$/;
var bound = (function f(a) {}).bind(null, 1), boundClass = (class {}).bind(null);
add(native.test(bound)); add(native.test(bound + "")); add(native.test(boundClass.toString()));
var root = Function.prototype.bind.call(Function.prototype);
add(typeof root); add(root());`);
  },
  TIMEOUT,
);

it(
  "converts objects in a program that derives a class and never names Object",
  async () => {
    // No HEAD: it names Object.
    await yieldToRpc();
    await agreesWithNode(
      `var out = ""; function add(v) { out += v + "|"; }
class A { valueOf() { return 7; } } class B extends A {} class C extends B { toString() { return "c"; } }
class D {} class E extends D {}
add(new B() + 1); add(\`\${new C()}\`); add(new C()); add(new E()); add({}); add([1, 2]); add(new E() * 1);
add(E); add(function () {}); add(E * 1); add(typeof Function.prototype.bind.call(Function.prototype));`,
      true,
      runnerOptions(),
      freshRealmOut,
    );
  },
  TIMEOUT,
);
