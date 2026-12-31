// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8878 — a call of a method name with two to five implementations compares the private tag of the callee and calls the
// implementation directly. Every row warms the call sites first, then changes what they must not miss, and is checked
// against node.
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunction, watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;

const CLASSES = `var out = "";
function put(v) { out += String(v) + ";"; }
function A(x) { this.x = x; }
function B(x) { this.x = x; this.b = 1; }
function C(x) { this.c = 1; this.x = x; }
A.prototype.name = function (p, q) { return "A" + this.x + p + q; };
B.prototype.name = function (p) { return "B" + this.x + p + arguments.length; };
C.prototype.name = function () { return "C" + this.x + arguments.length + arguments[1]; };
A.prototype.big = function (n) { return this.x > n; };
B.prototype.big = function (n) { return n === undefined; };
C.prototype.big = function () { return this.c; };
A.prototype.self = function () { "use strict"; return this; };
B.prototype.self = function () { return this; };
function name0(o) { return o.name(); }
function name1(o) { return o.name(1); }
function name3(o) { return o.name(1, 2, 3); }
function big(o) { return (o.big(5) ? "big" : "small") + o.big() + o.big(9); }
function self(o) { return o.self(); }
function all(o) { put([name0(o), name1(o), name3(o), big(o)].join()); }
var a = new A(7), b = new B(8), c = new C(9);
[a, b, c].forEach(function (o) { Object.keys(o); }); // a use that keeps them ordinary objects, not structs (#8948)
for (var i = 0; i < 3; i++) { all(a); all(b); all(c); put(self(a) === a); put(self(b) === b); }
`;

const ROWS: readonly (readonly [string, string])[] = [
  ["missing, extra and counted arguments, and a predicate with a boxed and an unboxed answer", ``],
  [
    "a method is replaced, deleted, borrowed and added again",
    `var was = A.prototype.name;
A.prototype.name = function (p) { return "new" + this.x + p; }; all(a); all(b);
A.prototype.name = C.prototype.name; all(a);
delete A.prototype.name; try { all(a); } catch (e) { put(e instanceof TypeError); }
A.prototype.name = 5; try { all(a); } catch (e) { put(e instanceof TypeError); }
A.prototype.name = was; all(a); B.prototype.name = was; all(b);`,
  ],
  [
    "an own property shadows the method, and is deleted again",
    `a.name = function (p) { return "own" + p + arguments.length; }; all(a);
a.name = c.name; all(a); delete a.name; all(a);
b.name = null; try { name1(b); } catch (e) { put(e instanceof TypeError); }
var plain = { x: "plain", name: A.prototype.name, big: C.prototype.big }; all(plain);`,
  ],
  [
    "an accessor answers the method, with its receiver, once for each call",
    `var reads = 0;
Object.defineProperty(b, "name", { get: function () { reads++; return this === b ? c.name : a.name; } });
all(b); put(reads);
Object.defineProperty(A.prototype, "big", { get: function () { reads++; return B.prototype.big; } }); all(a); put(reads);`,
  ],
  [
    "strict and sloppy this of primitives",
    `Number.prototype.self = A.prototype.self; String.prototype.self = B.prototype.self;
put(typeof self(5)); put(typeof self("s")); put(self("s") == "s");
Number.prototype.self = B.prototype.self; put(typeof self(5)); put(self(5) + 1);
Number.prototype.name = A.prototype.name; put(name1(4)); put(name3(4));
for (var n = 0; n < 2; n++) try { name1(n ? null : undefined); } catch (e) { put(e instanceof TypeError); }`,
  ],
  [
    "bound functions, arrows, classes' methods and built-in functions under the name",
    `a.name = B.prototype.name.bind(c, "bound"); all(a);
a.name = (function (v) { return function (p) { return v + p + (this === a); }; })("captured"); all(a);
a.name = (p) => "arrow" + p; all(a);
a.name = new (class { m(p) { return "class" + p + this.x; } })().m; all(a);
a.name = Math.max; put(name3(a)); put(name0(a));`,
  ],
  [
    "arguments run before the callee, and may replace the method",
    `function swap(v) { put("arg"); A.prototype.name = B.prototype.name; return v; }
put(a.name(swap(1), 2)); put(a.name(3)); put(b.name(swap(4), swap(5)));`,
  ],
  [
    "a method throws, recurses into the other implementation and is caught",
    `function P(n) { this.n = n; } function Q(n) { this.n = n; }
P.prototype.down = function (o) { if (this.n === 0) throw new RangeError("end" + o.n); this.n--; return o.down(this) + 1; };
Q.prototype.down = function (o) { try { return o.down(this) + 10; } finally { put("left" + this.n); } };
var p = new P(3), q = new Q(1);
try { p.down(q); } catch (e) { put(e instanceof RangeError); put(e.message); } put(p.n);
p.n = 1; Q.prototype.down = function () { return 5; }; put(p.down(q)); put(arguments_after());
function arguments_after() { a.name(1, 2, 3); return arguments.length; }`,
  ],
  [
    "generators and async functions are implementations too",
    `function G() {} function H() {} function K() {}
G.prototype.each = function* (n) { yield n; yield this === g; };
H.prototype.each = function (n) { return [n, "h"]; };
K.prototype.each = async function (n) { put("async" + n); return n; };
function each(o) { return o.each(4); }
var g = new G(), it = each(g); put(it.next().value); put(it.next().value); put(it.next().done);
put(each(new H()).join()); put(typeof each(new K()).then); put(each(new H()).length);`,
  ],
  [
    "one assignment that runs for several closures, and one function under two names",
    `function D() {} function E() {} function F() {}
D.prototype.val = function () { return "d"; };
E.prototype.val = D.prototype.val; E.prototype.other = function () { return this.val(); };
F.prototype.val = function () { return "f"; }; F.prototype.other = E.prototype.other;
function val(o) { return o.val() + (o.other ? o.other() : ""); }
put(val(new D())); put(val(new E())); put(val(new F()));`,
  ],
];

describe("#8878 calls of method names with several implementations", () => {
  it.each(ROWS)(
    "%s",
    async (_, source) => {
      await agreesWithNode(CLASSES + source, true, runnerOptions(), freshRealmOut);
    },
    SLOW,
  );

  it(
    "a proxy answers the method through its trap",
    async () => {
      const source = `var log = 0, p = new Proxy(a, { get: function (t, k) { log++; return k === "x" ? "trap" : t[k]; } });
put(name1(p)); put(big(p)); put(log); put(self(p) === p);`;
      await agreesWithNode(CLASSES + source, true, runnerOptions(), freshRealmOut);
    },
    SLOW,
  );

  it(
    "each call enters one function per set of candidates, and a name with six implementations keeps the dispatcher",
    async () => {
      const many = Array.from(
        { length: 6 },
        (_, i) => `function M${i}() {} M${i}.prototype.many = function () { return this.x + ${i}; };`,
      );
      const source = `${CLASSES}${many.join("\n")}
function first(o) { return o.self(); }
function many(o) { return o.many(); }
var m = new M0(); Object.keys(m); first(a); many(m);`;
      const { wat } = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
      const calls = (fn: string) => {
        const name = watFunctionNames(wat!).find((each) => each === fn || each.endsWith(`:${fn}`))!;
        return watCallTargets(wat!, watFunction(wat!, name)).filter((target) => /method/.test(target));
      };
      const entry = expect.stringMatching(/^__polymorphic_method_\d+_\d+__0$/);
      expect(calls("self")).toEqual([entry]);
      expect(calls("first")).toEqual(calls("self"));
      expect(calls("many")).toEqual(["__call_fn_method_0"]);
    },
    SLOW,
  );
});
