// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8570 — WeakRef and FinalizationRegistry (§26.1-26.2) on the Prepared path, against node. Each compile takes seconds,
// so the sub-checks share programs.
import { afterEach, expect, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, nodeOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 900_000;

const PRELUDE = `function t(f) { try { return String(f()); } catch (e) { return e.constructor.name + ":" + e.message; } }\n`;

/** node's answer to `body`, which is also written out: a check that both sides get wrong alike would show there. */
async function agrees(body: string, expected: string, node = nodeOut): Promise<void> {
  expect(node(PRELUDE + body)).toBe(expected);
  await agreesWithNode(PRELUDE + body, true, runnerOptions(), node);
}

it(
  "WeakRef: targets that can be held weakly, deref, the prototype and its receivers",
  async () =>
    agrees(
      `var o = {}, f = function () {}, s = Symbol("s");
var r = new WeakRef(o);
var out = "" + (r.deref() === o) + (r.deref() === o) + (new WeakRef(f).deref() === f) + (new WeakRef(s).deref() === s)
  + (new WeakRef(Symbol.iterator).deref() === Symbol.iterator) + (new WeakRef(r).deref() === r);
out += "|" + (r instanceof WeakRef) + (Object.getPrototypeOf(r) === WeakRef.prototype) + Object.keys(r).length
  + (WeakRef.prototype.constructor === WeakRef) + Object.prototype.toString.call(r) + typeof WeakRef + WeakRef.length + WeakRef.name;
out += "|" + [undefined, null, 1, "a", true, Symbol.for("r")].map(function (v) { return t(function () { return new WeakRef(v); }) === "TypeError:WeakRef: invalid target"; }).join("")
  + t(function () { return new WeakRef(); });
var deref = WeakRef.prototype.deref;
out += "|" + (deref.call(r) === o) + deref.length + deref.name;
var wrong = [{}, 1, undefined, new WeakMap(), new WeakSet(), new FinalizationRegistry(f), WeakRef.prototype];
for (var i = 0; i < wrong.length; i++) out += t(function () { return deref.call(wrong[i]); }).slice(0, 9);
out += t(function () { return WeakRef(o); }).slice(0, 9) + t(function () { return new r.deref(); }).slice(0, 9);`,
      "truetruetruetruetruetrue|truetrue0true[object WeakRef]function1WeakRef" +
        "|truetruetruetruetruetrueTypeError:WeakRef: invalid target" +
        `|true0deref${"TypeError".repeat(9)}`,
    ),
  SLOW,
);

it(
  "FinalizationRegistry: register's checks in order, unregister by token, no cleanup call, receivers",
  async () =>
    agrees(
      `var calls = 0; var g = new FinalizationRegistry(function () { calls++; });
var a = {}, b = {}, token = {}, s = Symbol("s");
var out = "" + g.register(a, 1) + g.unregister(token) + g.register(a, 1, token) + g.register(b, a, token) + g.register(b, token, s)
  + g.unregister(token) + g.unregister(token) + g.unregister(s) + g.unregister(s) + g.unregister(a);
out += "|" + g.register(a, undefined, a) + g.unregister(a) + g.register(s, "h", undefined) + g.register(g, 1, g) + g.unregister(g) + calls;
out += "|" + t(function () { return g.register(1, 1, 1); }) + "|" + t(function () { return g.register(a, a, 1); })
  + "|" + t(function () { return g.register(s, s); }) + "|" + t(function () { return g.register(); });
var bad = [null, 1, "a", false, Symbol.for("r")];
for (var i = 0; i < bad.length; i++) out += t(function () { return g.register(a, 1, bad[i]); }).slice(0, 33) + t(function () { return g.unregister(bad[i]); }).slice(0, 33);
out += t(function () { return g.unregister(); }).slice(0, 33);
out += "|" + t(function () { return new FinalizationRegistry(); }) + t(function () { return new FinalizationRegistry({}); }).slice(0, 9) + t(function () { return FinalizationRegistry(function () {}); }).slice(0, 9);
var P = FinalizationRegistry.prototype;
out += "|" + P.register.length + P.unregister.length + P.register.name + FinalizationRegistry.length + (g instanceof FinalizationRegistry) + Object.prototype.toString.call(g);
var wrong = [{}, 1, new WeakRef(a), new WeakSet(), P];
for (var i = 0; i < wrong.length; i++) out += t(function () { return P.register.call(wrong[i], a, 1); }).slice(0, 9) + t(function () { return P.unregister.call(wrong[i], a); }).slice(0, 9);`,
      "undefinedfalseundefinedundefinedundefinedtruefalsetruefalsefalse" +
        "|undefinedtrueundefinedundefinedtrue0" +
        "|TypeError:FinalizationRegistry.prototype.register: invalid target" +
        `${"|TypeError:FinalizationRegistry.prototype.register: target and holdings must not be same".repeat(2)}` +
        "|TypeError:FinalizationRegistry.prototype.register: invalid target" +
        `${"TypeError:Invalid unregisterToken".repeat(11)}` +
        `|TypeError:FinalizationRegistry: cleanup must be callable${"TypeError".repeat(2)}` +
        `|21register1true[object FinalizationRegistry]${"TypeError".repeat(10)}`,
    ),
  SLOW,
);

it(
  "FinalizationRegistry: a proxy is a callback where its innermost target is callable",
  async () =>
    agrees(
      `var proxied = function (v) { return new Proxy(v, {}); };
var out = [function () {}, proxied(function () {}), {}, proxied({})].map(function (v) {
  return t(function () { return new FinalizationRegistry(proxied(v)) instanceof FinalizationRegistry; }).slice(0, 9);
}).join();`,
      "true,true,TypeError,TypeError",
    ),
  SLOW,
);

it(
  "a subclass of either class: its own properties beside the inherited slots and methods",
  async () =>
    agrees(
      `class R extends WeakRef { constructor(t) { super(t); this.tag = 1; } }
class G extends FinalizationRegistry { constructor(f) { super(f); this.tag = 2; } }
var o = {}, token = {}; var r = new R(o); var g = new G(function () {});
var out = "" + (r.deref() === o) + r.tag + (r instanceof R) + (r instanceof WeakRef) + (Object.getPrototypeOf(r) === R.prototype);
out += "|" + g.register(o, 1, token) + g.unregister(token) + g.unregister(token) + g.tag + (g instanceof G) + (g instanceof FinalizationRegistry);
out += "|" + t(function () { return new R(1); }) + t(function () { return new G(1); }) + t(function () { return r.deref.call(g); }).slice(0, 9);`,
      "true1truetruetrue|undefinedtruefalse2truetrue" +
        "|TypeError:WeakRef: invalid targetTypeError:FinalizationRegistry: cleanup must be callableTypeError",
    ),
  SLOW,
);

it(
  "Object.prototype.toString: the initial tags in a program that cannot name @@toStringTag",
  async () =>
    agrees(
      `var tag = function (v) { return Object.prototype.toString.call(v); };
class R extends WeakRef { constructor(t) { super(t); } }
var out = [new WeakRef({}), new FinalizationRegistry(function () {}), WeakRef.prototype, FinalizationRegistry.prototype,
  new R({}), Object.create(WeakRef.prototype), {}].map(tag).join();`,
      "[object WeakRef],[object FinalizationRegistry],[object WeakRef],[object FinalizationRegistry]," +
        "[object WeakRef],[object WeakRef],[object Object]",
    ),
  SLOW,
);

it(
  "Object.prototype.toString: the tag as the program left it",
  async () =>
    agrees(
      `var tag = function (v) { return Object.prototype.toString.call(v); };
var r = new WeakRef({}), g = new FinalizationRegistry(function () {}), own = new WeakRef({});
var out = [tag(r), tag(g), tag(own)];
Object.defineProperty(own, Symbol.toStringTag, { value: "Own" }); out.push(tag(own), tag(r));
Object.defineProperty(g, Symbol.toStringTag, { value: 1 }); out.push(tag(g));
out.push(delete WeakRef.prototype[Symbol.toStringTag], tag(r), tag(own), tag(WeakRef.prototype));
out = out.join();`,
      "[object WeakRef],[object FinalizationRegistry],[object WeakRef],[object Own],[object WeakRef],[object Object]," +
        "true,[object Object],[object Own],[object Object]",
      freshRealmOut,
    ),
  SLOW,
);
