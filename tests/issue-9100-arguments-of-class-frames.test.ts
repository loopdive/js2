// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9100 — the arguments object of a class's async methods, generators and async generators, and `arguments` as a name
// like any other. Each program prints as node does, a settled promise with the number of its microtask (`TICKS`).
import { afterEach, it, vi } from "vitest";
import { abortsAtRunTime, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { TICKS, prints, printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;
const agrees = (what: string, program: string) => it(what, async () => printsAsNode(TICKS + program), SLOW);

agrees(
  "an async method's object outlives its suspension and maps no parameter",
  `function first(a) { return a[0] + ":" + a.length; } function put(a) { a[0] = 7; }
class C {
  async m(x) { x = 5; await 0; arguments[0] += 10; return [x, arguments[0], arguments.length, first(arguments)]; }
  async w(x) { put(arguments); await 0; return [x, arguments[0]]; }
  async d(x = 3, y) { let a = arguments; x++; await 0; return [x, y, a === arguments, a.length, a[0]]; }
  async r(x, ...rest) { await 0; return [rest.length, arguments.length, arguments[2]]; }
  async p({ k }) { await 0; return k + arguments.length; }
  async c() { try { return arguments.callee; } catch (e) { return e.name; } }
  async l(x) { return arguments.length; }
  async i(k) { await 0; return arguments[k]; }
  async t(x = arguments[1], y = missing) { return x; }
  static async s() { await 0; return Math.max(...arguments) + [].slice.call(arguments, 1).join(); }
  async #q(x) { x = 0; await 0; return Array.from(arguments).join("|"); }
  static async #z(x) { x = 0; await 0; return arguments[0] + arguments.length; }
  q() { return this.#q(4, 5); }
  static z() { return C.#z(4, 5); }
  async ["k" + 1]() { return arguments[1]; }
}
var c = new C();
on("m", c.m(1, 2)); on("w", c.w(1)); on("w0", c.w()); on("d", c.d()); on("d2", c.d(1, 2, 3)); on("r", c.r(1, 2, 3)); on("p", c.p({ k: 1 }, 2));
on("c", c.c()); on("l", c.l(1, 2, 3)); on("l0", c.l()); on("i", c.i(1, 8)); on("t", c.t(0, 2)); on("t1", c.t(undefined, 2));
on("s", C.s(1, 9, 4)); on("q", c.q()); on("z", C.z()); on("k", c.k1(3, 4)); on("free", (0, c.l)(1));
print("sync"); ticks(8);`,
);

agrees(
  "a generator's and an async generator's object across a yield",
  `class C {
  *g(x, _ = 0) { yield [x, arguments[0]]; arguments[0] = 1; yield [x, arguments[0]]; x = 2; yield [x, arguments[0], arguments.length]; }
  static *s(x) { x = 9; yield* arguments; delete arguments[0]; yield arguments[0]; arguments.length = 1; yield arguments.length; }
  *n() { for (let i = 0; i < arguments.length; i++) yield arguments[i]; }
  *l(x) { yield arguments.length; yield arguments[0]; }
  *#p() { yield* arguments; }
  p() { return [...this.#p(6, 7)]; }
  async *a(x) { yield arguments.length; x = 3; yield x + ":" + arguments[0]; let r = yield arguments; return r + arguments[1]; }
  static async *#h(x) { for (const v of arguments) yield v; x = 0; await 0; yield arguments[0]; }
  static h() { return C.#h(1, 2); }
}
var c = new C();
print(JSON.stringify([...c.g()])); print(JSON.stringify([...c.g(5, 6, 7)])); print([...C.s(1, 2)].join()); print([...c.n(1, 2, 3)].join());
print([...c.n()].length); print([...c.l(4, 5)].join()); print(c.p().join());
var it = c.a(1, 7); on("1", it.next()); on("2", it.next()); it.next().then((o) => print(o.value.length + ":" + o.value[1])); on("4", it.next(5));
var h = C.h(); on("h1", h.next()); on("h2", h.next()); on("h3", h.next()); on("h4", h.next()); ticks(12);`,
);

agrees(
  "arrows and functions in them",
  `function count() { return arguments.length; }
class C {
  async m(x) { let a = arguments; var i = async (y) => { await 0; x = 10; return [a === arguments, arguments[0] + y]; }; return i(1); }
  static async s() { await 0; return (() => () => arguments.length)()(); }
  *g(x) { x = 5; yield (() => arguments[0])(); yield [1].map(() => arguments[1])[0]; yield (() => { arguments[0] = 8; return x; })(); yield arguments[0]; }
  async *a() { yield count(...arguments); yield await (async () => arguments[0])(); }
  async #p() { return () => arguments; }
  async p() { return (await this.#p(3, 4))()[1]; }
  async o() { let a = arguments; return async function () { return [a === arguments, arguments.length]; }; }
  async d(x, f = () => arguments[0]) { x = 8; await 0; return f(); }
  async e(x) { class D { m() { return arguments.length; } k = 1; } return new D().m(1, 2) + arguments[0]; }
}
var c = new C();
on("m", c.m(3)); on("s", C.s(1, 2)); print([...c.g(1, 2)].join()); var it = c.a(4, 5, 6); on("a1", it.next()); on("a2", it.next());
on("p", c.p()); c.o(1).then((f) => on("o", f(1, 2))); on("d", c.d(4)); on("e", c.e(4)); ticks(12);`,
);

agrees(
  "in a derived class, through super and by call and apply",
  `class B { async m(x) { x = 0; await 0; return [].join.call(arguments); } *g() { yield* arguments; } }
class C extends B { async m() { return "C" + (await super.m(...arguments, arguments.length)); } *g() { yield* super.g(arguments[1]); yield arguments.length; } }
var c = new C(); on("m", c.m(1, 2)); print([...c.g(1, 2)].join()); on("apply", c.m.apply(c, [5])); on("call", B.prototype.m.call(null, 1, 2));
var b = B.prototype.g.bind(null, 7); print([...b(8)].join()); ticks(12);`,
);

agrees(
  "a function named arguments binds its name in the body, not in the parameters",
  `var args; function f(x = args = arguments) { function arguments() {} return typeof arguments; } print(f()); print(typeof args + args.length);
var g = function (x = arguments, y = () => arguments) { function arguments() { return 3; } return [x.length, y() === x, arguments()].join(); };
print(g()); print(g(undefined, undefined, 1));
function* h(x = args = arguments) { function arguments() {} yield typeof arguments; } print([...h(undefined, 3)].join()); print(args.length + "" + args[1]);
function k(x = arguments) { let arguments = 3; return x.length + arguments; } print(k(undefined, 1));
var a = async function (x = arguments) { function arguments() {} await 0; return [x.length, typeof arguments]; }; on("a", a());
function v(x = arguments) { var arguments; return typeof arguments + (x === arguments); } print(v()); ticks(3);`,
);

// Node's V8 lets such a function replace the arguments object; B.3.2.1 step 2.a.ii does not (test262's
// annexB/language/function-code/block-decl-func-skip-arguments.js).
it(
  "a function named arguments in a block is the block's only",
  () =>
    prints(
      `(function (x) { { print(typeof arguments()); function arguments() {} print(typeof arguments); } print(arguments[0] + x); })(4);
(function () { { function arguments() {} } print(arguments.length); })(4, 5);`,
      ["undefined", "function", "8", "2"],
    ),
  SLOW,
);

agrees(
  "outside every function arguments is a name like any other",
  `if (false) { arguments++; } print(typeof arguments);
try { arguments++; } catch (e) { print(e.name); } try { print(arguments); } catch (e) { print(e.name); }
function f() { arguments = 3; return arguments; } print(f()); print(typeof arguments);`,
);

agrees(
  "a sloppy script's assignment creates it as a global",
  `arguments = 1; print(arguments); arguments++; print(arguments + 1); arguments += 5;
function f() { return arguments.length; } print(f(1, 2)); print((() => arguments)()); var g = (x) => { arguments = x; }; g(9);
print(arguments); print(this.arguments); print(delete arguments); print(typeof arguments);`,
);

agrees(
  "a write through the script's this creates it as a global",
  `this.arguments = 5; print(typeof arguments); print(arguments); function f() { return arguments.length; } print(f(1));
print((() => arguments)()); function g() { return { [arguments[0]]() { return arguments.length; } }; } print(g("a").a(1, 2));`,
);

agrees(
  "a block's function of the name is the script's property",
  `{ function arguments() { return 4; } } print(this.arguments === arguments); print(this.arguments());
function f() { return typeof arguments; } print(f());`,
);

agrees(
  "a script's own declaration of the name",
  `var arguments = 4; function f() { return arguments.length; } print(arguments + f(1)); arguments++; print((() => arguments)());`,
);

agrees(
  "a with statement around and over the object",
  `var callee = 0, b, o = { callee: "a" };
var r = (function () { with (arguments) { callee = 1; b = true; } return arguments; })(o); print(callee + o.callee + r.callee + b);
function f(x, y) { with (arguments) { x = length; length = 1; } return x + ":" + arguments.length + arguments[0]; } print(f(1, 2));
function g(x) { with ({ arguments: [4] }) { arguments[0] = 9; x = arguments[0]; } return [x, arguments[0], arguments.length].join(); } print(g(1, 2));
function h(x) { with ({ x: 2 }) { return (() => x + arguments[0])(); } } print(h(1));
function k(x) { var a = arguments; with ({ x: 2 }) { x = 3; delete a[0]; } a[0] = 6; return [x, a[0]].join(); } print(k(1));
function* m(x) { with (arguments) { yield length; x = 5; } yield arguments[0]; } print([...m(1, 2)].join());
function n(x) { with (arguments) { arguments = 5; length = 9; } return arguments; } print(n(1));
function p() { with ({}) { return (() => arguments.length + arguments["length"])(); } } print(p(1, 2));
function q(o) { with (o) { return arguments.length; } } print(q({ arguments: 'abc' })); print(q({}, 2));
function s() { with ({}) { arguments.length = 5; arguments.length++; } return arguments.length; } print(s(1));
function* t() { with ({}) { yield arguments.length; } } print(t(1, 2).next().value);`,
);

agrees(
  "a method's computed name reads the object of the function around it",
  `function f() { var o = { [arguments[1]]() { return 2; }, get [arguments[0] + 1]() { return arguments.length; } }; return Object.keys(o).join() + o.a1; }
print(f("a", "b"));
function g() { return { *[arguments.length]() { yield* arguments; } }; } print([...g(1, 2)[2](6, 7)].join());
class D { m() { class C { [arguments[0]]() { return arguments.length; } static [arguments.length] = 4; } return new C().k(1, 2) + ":" + C[1]; } }
print(new D().m("k"));
function r() { arguments = ["n"]; return { [arguments[0]]() { return 2; } }; } print(r().n());
function s() { var arguments = "k"; class C { static [arguments]() { return 3; } } return C.k(); } print(s());
function t() { var arguments = ["k"]; return { get [arguments[0]]() { return 1; } }.k; } print(t());
function u() { return (() => ({ [arguments[0]]() { return 5; } }))().z(); } print(u("z"));
function v() { return { [(() => arguments[0])()]() { return 4; } }.z(); } print(v("z"));`,
);

it(
  "a labelled function named arguments stops the function",
  () =>
    abortsAtRunTime(
      `function f() { l: function arguments() { return 8; } return arguments(); } f();`,
      runnerOptions(),
      undefined,
    ).then(() => undefined),
  SLOW,
);
