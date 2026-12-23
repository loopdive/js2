// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { runInNewContext } from "node:vm";
import { afterEach, expect, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it(
  "changes live prototype chains and rejects invalid mutations in specification order",
  () =>
    agreesWithNode(
      `
var out = "", a = {}, b = { v: 1 }, c = { v: 2 }, child = Object.create(a);
var change = Object.setPrototypeOf;
function read() { return child.v; }
out += typeof read();
out += change(a, b) === a;
out += read();
Object.setPrototypeOf(a, c);
out += read();
try { change(c, child); } catch (e) { out += e.name; }
try { change(a, a); } catch (e) { out += e.name; }
out += read();
change(a, null);
out += typeof read();
out += Object.getPrototypeOf(a) === null;
Object.preventExtensions(a);
out += change(a, null) === a;
try { change(a, b); } catch (e) { out += e.name; }
out += change(Object.prototype, null) === Object.prototype;
try { change(Object.prototype, {}); } catch (e) { out += e.name; }
out += change(42, b);
try { change(42, 0); } catch (e) { out += e.name; }
try { change(null, c); } catch (e) { out += e.name; }
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "distinguishes proxy trap failure from a successful change and checks the target after the trap",
  () =>
    agreesWithNode(
      `
var out = "", a = {}, b = {}, calls = 0;
var handler = { setPrototypeOf: function (target, proto) {
  calls++;
  out += this === handler;
  out += target === a;
  out += proto === b;
  return false;
} };
var p = new Proxy(a, handler);
try { Object.setPrototypeOf(p, 0); } catch (e) { out += e.name; }
out += calls;
out += Reflect.setPrototypeOf(p, b);
try { Object.setPrototypeOf(p, b); } catch (e) { out += e.name; }
out += calls;
var f = new Proxy(a, {});
out += Object.setPrototypeOf(f, b) === f;
out += Object.getPrototypeOf(a) === b;
var trap = new Proxy(a, {setPrototypeOf: function(t, v) { Object.preventExtensions(t); return true; }});
out += Reflect.setPrototypeOf(trap, b);
try { Reflect.setPrototypeOf(trap, null); } catch (e) { out += e.name; }
out += Reflect.setPrototypeOf(a, null);
try { Reflect.setPrototypeOf(1, {}); } catch (e) { out += e.name; }
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "observes a removed array iterator after prototype replacement",
  () =>
    agreesWithNode(
      `
var out = "", a = [1];
Object.setPrototypeOf(a, {});
try { for (var x of a) { out += x; } } catch (e) { out += e.name; }
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "invalidates inherited misses after deleting an own property and replacing the prototype",
  () =>
    agreesWithNode(
      `
var out = "", parent = { x: 1 }, child = Object.create(parent), calls = 0;
child.v = 7;
function read(o) { return o.x; }
out += read(child);
delete parent.x;
out += typeof read(child);
Object.setPrototypeOf(parent, { get x() { calls++; return this.v; } });
out += read(child);
out += calls;
Object.setPrototypeOf(parent, null);
out += typeof read(child);
out += calls;
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "takes a proxy where only its being an object counts",
  () =>
    agreesWithNode(
      `
var out = "", proxy = new Proxy({}, {}), seen;
out += Object.setPrototypeOf(5, proxy);
var p = new Proxy({}, { setPrototypeOf: function (t, v) { seen = v; return true; } });
out += Reflect.setPrototypeOf(p, proxy);
out += seen === proxy;
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "gives an object the text its new prototype chain ends in",
  () =>
    agreesWithNode(
      `
var out = "", tag = Object.prototype.toString, plain = {}, array = [1, 2], view = new Uint8Array(2), heir = {}, json = {};
Object.setPrototypeOf(plain, { x: 1 });
out += plain;
out += array;
Object.setPrototypeOf(array, {});
out += array;
out += tag.call(view);
Object.setPrototypeOf(view, {});
out += view;
Object.setPrototypeOf(heir, Map.prototype);
out += heir;
Object.setPrototypeOf(json, JSON);
out += json;
function Heir() {}
Heir.prototype = JSON;
out += new Heir();
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "converts an object key in a program that could read setPrototypeOf by a computed key",
  () =>
    agreesWithNode(
      `
var out = "", O = Object, x = [], object = { valueOf: function () { return "+1"; } };
x[object] = 0;
out += x["[object Object]"];
out += typeof O;
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

const TAG_SOURCE = "a prototype change of a built-in object whose @@toStringTag is taken to be its own";
const ROOTLESS_CHAIN =
  "ToPrimitive of an object without a toString, in a program whose Object.create or setPrototypeOf may leave a chain without the root";

// What the path assumes of a prototype holds only while none changes: elsewhere it stops by name, it never guesses.
it.each([
  [
    "a RegExp replaced with another prototype's exec",
    `var p = Object.create(RegExp.prototype); p.exec = function () { return null; };
var re = /a/; Object.setPrototypeOf(re, p);
var out = "a".replace(re, "Z");`,
    "String.prototype.replace on a RegExp whose prototype is not RegExp.prototype",
  ],
  [
    "a function replacement for a RegExp with another prototype's exec",
    `var p = Object.create(RegExp.prototype); p.exec = function () { return null; };
var re = /a/; Object.setPrototypeOf(re, p);
var out = "a".replace(re, function () { return "Z"; });`,
    "String.prototype.replace on a RegExp whose prototype is not RegExp.prototype",
  ],
  [
    "a split by a RegExp with an ordinary object as its prototype",
    `var re = /b/g; Reflect.setPrototypeOf(re, {});
var out = "abc".split(re).length;`,
    "String.prototype.split on a RegExp whose prototype is not RegExp.prototype",
  ],
  [
    "a tagged prototype behind another",
    `Object.setPrototypeOf(Set.prototype, Map.prototype);
var out = "" + new Set();`,
    TAG_SOURCE,
  ],
  [
    "the changed prototype of a primitive, whose tag it answers",
    `Object.setPrototypeOf(Number.prototype, Map.prototype);
var out = Object.prototype.toString.call(1);`,
    TAG_SOURCE,
  ],
  [
    "the text of an object without a prototype",
    `var n = { a: 1 }; Object.setPrototypeOf(n, null);
try { n + ""; } catch (e) {}`,
    ROOTLESS_CHAIN,
  ],
  [
    "the text of an object an aliased setPrototypeOf changed",
    `var set = Reflect.setPrototypeOf, n = { a: 1 }; set(n, null);
try { n + ""; } catch (e) {}`,
    ROOTLESS_CHAIN,
  ],
])(
  "stops by name at %s",
  async (_label, source, reason) => {
    await abortsAtRunTime(source, runnerOptions(), reason, (script) => runInNewContext(script));
  },
  180000,
);

it("stops by name at a TypedArray as a prototype, whose elements an ordinary walk cannot see", async () => {
  const source = "Object.setPrototypeOf({}, new Uint8Array([4, 5]));";
  expect(await abortsAtRunTime(source, runnerOptions())).toContain("typed-array-internal-m");
}, 180000);
