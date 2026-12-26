// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8822 — `super(…)` of a built-in parent is one shared function per program: each derived class used to write the
// construction of every built-in the program names in an `extends`. The answers agree with node
// (tests/helpers/prepared-node-agreement.ts); the sharing is read from the emitted module. The families' own rules are
// in tests/issue-8441-ir-class-extends-builtins.test.ts.
import { expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunction, watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;
const SHARED = "__super_builtin";
const WEAK = `class SafeWeakRef extends WeakRef { constructor(target) { super(target); } }
class SafeFinalizationRegistry extends FinalizationRegistry { constructor(cleanup) { super(cleanup); } }`;
const OUTCOME = `function outcome(C, v) {
  try { return "" + (new C(v) instanceof C); } catch (e) { return e instanceof TypeError ? "TypeError" : String(e); }
}`;

async function emitted(source: string) {
  const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  const wat = result.wat!;
  // Equal arms of several functions are one function too (#9564): its calls count for each caller.
  const targets = (name: string): readonly string[] =>
    watCallTargets(wat, watFunction(wat, name)).flatMap((each) =>
      each.startsWith("__shared_arm_") ? targets(each) : each,
    );
  return { names: watFunctionNames(wat), targets };
}

it.each([
  [
    "the weak classes, as the program's first statements",
    `${WEAK}
var target = { a: 1 }, ref = new SafeWeakRef(target), registry = new SafeFinalizationRegistry(function () {});
var out = [ref.deref() === target, ref instanceof SafeWeakRef, ref instanceof WeakRef,
  Object.getPrototypeOf(SafeWeakRef) === WeakRef, Object.getPrototypeOf(SafeWeakRef.prototype) === WeakRef.prototype,
  registry instanceof SafeFinalizationRegistry, registry instanceof FinalizationRegistry,
  registry.register(target, 1, target), registry.unregister(target), registry.unregister(target)].join();`,
  ],
  [
    "a weak class without a constructor, its subclass, and instance methods beside the inherited ones",
    `class R extends WeakRef { read() { return this.deref().a; } }
class S extends R { constructor(target) { super(target); this.own = 2; } }
class G extends FinalizationRegistry { track(v) { this.register(v, 0, v); return this.unregister(v); } }
var s = new S({ a: 5 });
var out = [s.read(), s.own, s instanceof R, new G(function () {}).track({})].join();`,
  ],
  [
    "Reflect.construct with another new.target, whose prototype the object takes",
    `${WEAK}
function Other() {}
var ref = Reflect.construct(SafeWeakRef, [{ a: 3 }], Other);
var registry = Reflect.construct(SafeFinalizationRegistry, [function () {}], Other);
var out = [Object.getPrototypeOf(ref) === Other.prototype, ref instanceof WeakRef, WeakRef.prototype.deref.call(ref).a,
  Object.getPrototypeOf(registry) === Other.prototype,
  FinalizationRegistry.prototype.unregister.call(registry, ref)].join();`,
  ],
  [
    "a target that cannot be held weakly and a callback that is none are a TypeError",
    `${WEAK}
${OUTCOME}
class R extends WeakRef {}
class G extends FinalizationRegistry {}
var out = "", values = [undefined, null, 1, "a", true, 1n, Symbol.for("q"), Symbol("q"), {}, function () {}, class {}];
for (var i = 0; i < values.length; i++)
  out += [SafeWeakRef, R, SafeFinalizationRegistry, G].map(function (C) { return outcome(C, values[i]); }).join() + ";";
try { new R(); } catch (e) { out += e instanceof TypeError; }
try { new G(); } catch (e) { out += e instanceof TypeError; }`,
  ],
  [
    "several families and a source parent in one program, each with its own argument rules",
    `class M extends Map {} class W extends WeakMap {} class S extends Set {} class X extends WeakSet {}
class R extends WeakRef {} class A extends Array {} class E extends TypeError {} class D extends Date {}
class N extends Number {} class T extends String {} class O extends Object {}
class Base { constructor(v) { this.v = v; } } class Own extends Base { constructor(v) { super(v + 1); } }
var key = {};
var out = [new M([[1, 2]]).get(1), new M().size, new W([[key, 3]]).get(key), new S([4, 4]).size, new X([key]).has(key),
  new R(key).deref() === key, new A(3).length, new A(1, 2).join("+"), new E("m").message, new D(7).getTime(),
  new D(2020, 1).getMonth(), Number(new N()), String(new T()), String(new T(undefined)), new O(1) instanceof O,
  new Own(1).v].join("|");`,
  ],
  [
    "a bound built-in as the parent",
    `class Named extends Map {}
var Bound = Map.bind(null, [[1, 2]]);
Bound.prototype = Map.prototype;
class M extends Bound {}
var m = new M();
var out = [m.get(1), m instanceof M, new Named([[3, 4]]).get(3)].join();`,
  ],
])(
  "agrees with node: %s",
  async (_name, source) => {
    await agreesWithNode(source, true, runnerOptions());
  },
  SLOW,
);

it(
  "every derived constructor calls the one function, and holds none of the constructions",
  async () => {
    const classes = (parents: readonly string[]) =>
      parents.map((parent, i) => `class C${i} extends ${parent} { constructor(v) { super(v); } }`).join("\n");
    const program = (parents: readonly string[]) => `${classes(parents)}\nvar out = String(new C0([]).size);`;
    const callsOf = async (parents: readonly string[]) => {
      const { names, targets } = await emitted(program(parents));
      expect(names.filter((name) => name === SHARED)).toHaveLength(1);
      const calls = parents.map((_, i) => targets(`C${i}_new`));
      for (const each of calls) expect(each.filter((name) => name === SHARED)).toHaveLength(1);
      return calls[0]!.length;
    };
    expect(await callsOf(["Map", "Set", "WeakRef", "Date", "Error"])).toBe(await callsOf(["Map"]));
  },
  SLOW,
);

it(
  "a program whose classes extend its own classes has no such function",
  async () => {
    const source = `class A { constructor(v) { this.v = v; } }
class B extends A { constructor(v) { super(v); } }
var out = String(new B(1).v);`;
    expect((await emitted(source)).names).not.toContain(SHARED);
  },
  SLOW,
);

it("keeps the site's own refusal in a program that reads a `Symbol` of its own", async () => {
  // The conversion of the pattern refuses, at the `super(…)` that asks for it.
  const source = `function own(Symbol) { return Symbol; }
class D extends RegExp { constructor(v) { super(v); } }
var out = String(new D("a").test("a"));
own(1);`;
  expect(await refusal(source)).toContain("ToPrimitive of an object in a program that names 'Symbol'");
});
