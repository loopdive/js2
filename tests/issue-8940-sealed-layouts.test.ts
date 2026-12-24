// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8940) Which constructors get a sealed layout, and that every claim about their objects holds while a program runs.
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkSealedLayouts, layoutsOf } from "./helpers/sealed-claims.ts";

const P = "function P(x) { this.x = x; this.y = 1; }\n";

/** Programs with a constructor `P` whose objects need the general form, and why. */
const OPEN: [use: string, source: string, reason: string][] = [
  ["a computed key", `${P} var p = new P(1), k = "x"; k += ""; p[k];`, "computed key"],
  [
    "a store under a computed key",
    `${P} var p = new P(1); for (var i = 0; i < 2; i++) p["k" + i] = i;`,
    "computed key",
  ],
  ["an index", `${P} new P(1)[0];`, "computed key"],
  ["an alias in an object", `${P} var o = { p: new P(1) }, q = o.p, k = "" + "x"; q[k] = 2;`, "computed key"],
  ["an alias in an array", `${P} var a = [new P(1)], k = "" + "x"; a[0][k] = 2;`, "computed key"],
  [
    "an alias through a closure",
    `${P} function f(p) { return function (k) { return p[k]; }; } f(new P(1))("x");`,
    "computed key",
  ],
  ["delete", `${P} var p = new P(1); delete p.x;`, "deleted property"],
  [
    "defineProperty",
    `${P} var p = new P(1); Object.defineProperty(p, "x", { get: function () { return 7; } }); p.x;`,
    "built-in on an instance",
  ],
  ["Object.assign", `${P} Object.assign(new P(1), { z: 1 });`, "built-in on an instance"],
  ["Object.assign from it", `${P} Object.assign({}, new P(1));`, "built-in on an instance"],
  ["Object.keys", `${P} Object.keys(new P(1));`, "built-in on an instance"],
  ["freeze", `${P} Object.freeze(new P(1));`, "built-in on an instance"],
  ["JSON inside an array", `${P} JSON.stringify([new P(1)]);`, "built-in on an instance"],
  ["hasOwnProperty", `${P} new P(1).hasOwnProperty("x");`, "built-in on an instance"],
  ["setPrototypeOf", `${P} Object.setPrototypeOf(new P(1), { z: 1 });`, "built-in on an instance"],
  ["__proto__", `${P} var p = new P(1); p.__proto__ = { x: 2 };`, "changed prototype"],
  ["for in", `${P} for (var k in new P(1)) k;`, "keys are observed"],
  ["for in that writes", `${P} var p = new P(1); for (var k in p) p[k] = "s";`, "keys are observed"],
  ["in", `${P} "x" in new P(1);`, "keys are observed"],
  ["a spread", `${P} ({ ...new P(1) });`, "read as a whole"],
  ["a pattern", `${P} var { x } = new P(1);`, "read as a whole"],
  ["addition", `${P} new P(1) + 1;`, "converted to a primitive"],
  ["a comparison", `${P} new P(1) < 2;`, "converted to a primitive"],
  ["== with a number", `${P} new P(1) == 1;`, "converted to a primitive"],
  ["the text of an array", `${P} "" + [new P(1)];`, "converted to a primitive"],
  ["join", `${P} [new P(1)].join();`, "converted to a primitive"],
  ["a template", `${P} \`\${new P(1)}\`;`, "converted to a primitive"],
  ["a key", `${P} var o = {}; o[new P(1)] = 1;`, "converted to a primitive"],
  ["eval", `${P} var p = new P(1); eval("p.x = 's'");`, "dynamic code"],
  ["with", `${P} var p = new P(1); with (p) { x = "s"; }`, "dynamic code"],
  [
    "a prototype method that is a field",
    `${P} P.prototype.z = 1; var p = new P(1); p.z; p.z = 2;`,
    "field on the prototype",
  ],
  [
    "a getter on the prototype",
    `${P} Object.defineProperty(P.prototype, "g", { get: function () { return 1; } }); new P(1).g;`,
    "accessor",
  ],
  [
    "a getter in place of a field",
    `${P} Object.defineProperty(P.prototype, "x", { set: function () {} }); new P(1).x;`,
    "accessor",
  ],
  [
    "a read-only property above a field",
    `function P(x) { this.x = x; } Object.defineProperty(P.prototype, "x", { value: 1 }); new P(2).x;`,
    "field on the prototype",
  ],
  [
    "a frozen prototype with the field's name",
    `function P(x) { this.x = x; } P.prototype.x = 0; Object.freeze(P.prototype); new P(2).x;`,
    "field on the prototype",
  ],
  [
    "a field of Object.prototype's name",
    `function P(x) { this.x = x; } var p = new P(1); p.toString; p.toString = 1;`,
    "field on the prototype",
  ],
  [
    "a name added to Object.prototype",
    `Object.prototype.z = 5; ${P} var p = new P(1); p.z; p.z = 2;`,
    "field on the prototype",
  ],
  ["an array as prototype", `${P} P.prototype = []; new P(1).x;`, "open prototype"],
  ["a primitive prototype", `${P} P.prototype = 1; new P(1).x;`, "open prototype"],
  [
    "Reflect.construct",
    `${P} function Q() {} Q.prototype.x = 1; Reflect.construct(P, [1], Q).x;`,
    "constructed indirectly",
  ],
  ["another object", `function P(x) { this.x = x; if (x) return { x: "s" }; } new P(1).x;`, "returns another object"],
  ["an instance as a prototype", `${P} function Q() {} Q.prototype = new P(1); new Q().x;`, "serves as a prototype"],
  ["Object.create", `${P} Object.create(new P(1)).x;`, "built-in on an instance"],
  [
    "one unit, two constructors",
    `function make() { return function P(x) { this.x = x; }; } var A = make(), B = make(); new A(1); new B("s");`,
    "made several times",
  ],
  ["an export", `${P} export var p = new P(1);`, "leaves the program"],
  ["a result of an export", `${P} export function f() { return new P(1); } f();`, "leaves the program"],
  ["an unknown function", `${P} export function f(g) { g(new P(1)); } f(function () {});`, "leaves the program"],
  ["await", `${P} async function f() { await new P(1); } f(); export {};`, "awaited"],
  ["a class", `class P { constructor() { this.x = 1; } } new P().x;`, "ES2015 class"],
];

/** Programs whose constructors are sealed, with the fields of `P`. A `*` can be read before its first store. */
const SEALED: [what: string, source: string, fields: string][] = [
  ["the types of all stores", `${P} var p = new P(1.5); p.y = 2; p.x;`, "x:f64 y:i32"],
  ["a later store of another type", `${P} var p = new P(1); p.x = "s"; p.x;`, "x:dynamic y:i32"],
  ["counting is no int32", `${P} var p = new P(1); p.y++; p.y;`, "x:i32 y:f64"],
  ["-0 is no int32", `function P() { this.x = -0; this.y = 0 * -1; } new P().x;`, "x:f64 y:f64"],
  ["bit operations", `function P(v) { this.x = v | 0; this.y = v >>> 0; } new P(-1).y;`, "x:i32 y:f64"],
  ["the counter of a loop", `function P(v) { this.x = v; } for (let i = 0; i < 3; i++) new P(i).x;`, "x:i32"],
  ["a counter without a bound", `function P(v) { this.x = v; } for (var i = 0; i < 3; i += 0.5) new P(i).x;`, "x:f64"],
  ["null", `function P(n) { this.n = n; } new P(new P(null)).n;`, "n:{P}?null"],
  ["null and undefined", `function P(n) { this.n = n; } new P(null).n; new P(undefined).n;`, "n:dynamic"],
  [
    "a missing argument",
    `function P(a, b) { this.a = a; this.b = b; } new P(1).b; new P(1, 2).b;`,
    "a:i32 b:i32?undefined",
  ],
  ["a field that is stored later", `${P} var p = new P(1); p.z; p.z = true; p.z;`, "x:i32 y:i32 z*:boolean?undefined"],
  [
    "a read before the store",
    `function P() { this.a = this.b; this.b = 1; } new P().a;`,
    "a:i32?undefined b*:i32?undefined",
  ],
  [
    "this in other hands before the store",
    `var seen; function P() { seen = this; look(); this.b = 1; } function look() { seen.b; } new P();`,
    "b*:i32?undefined",
  ],
  [
    "a branch that stores",
    `function P(c) { if (c) this.a = 1; this.b = 2; } new P(false).a; new P(true).a;`,
    "b:i32 a*:i32?undefined",
  ],
  [
    "a helper of the constructor",
    `function P(v) { this.init(v); this.c = true; } P.prototype.init = function (v) { this.a = v; this.b = "s"; }; new P(1).a;`,
    "a:i32 b:string c:boolean",
  ],
  [
    "a helper that a branch calls",
    `function P(c) { if (c) this.init(); this.b = 1; } P.prototype.init = function () { this.a = 1; }; new P(false).a; new P(true).a;`,
    "b:i32 a*:i32?undefined",
  ],
  [
    "a helper that can leave",
    `function P(c) { init.call(this, c); this.b = 1; } function init(c) { if (c) return; this.a = 1; } new P(true).a; new P(false).a;`,
    "a*:i32?undefined b*:i32?undefined",
  ],
  [
    "the constructor called on another object",
    `${P} var o = {}; P.call(o, "s"); P.apply(o, ["s"]); new P(1).x;`,
    "x:i32 y:i32",
  ],
  [
    "a parent's constructor",
    `function B(v) { this.v = v; } B.prototype.get = function () { return this.v; };
    function P(v) { B.call(this, v); this.w = "s"; } P.prototype = new B(0); P.prototype.constructor = P; new P(1).get();`,
    "v:i32 w:string",
  ],
  [
    "Object.create for the parent",
    `function B(v) { this.v = v; } B.prototype.get = function () { return this.v; };
    function P(v) { B.call(this, v); } P.prototype = Object.create(B.prototype); new P(1).get(); new B("s").get();`,
    "v:i32",
  ],
  [
    "identity, instanceof and collections",
    `${P} var p = new P(1), a = [p], m = new Map([[p, 1]]); a.indexOf(p); m.get(p); p instanceof P; p === a[0]; typeof p; if (p) a.push(p); a.map(function (q) { return q.x; });`,
    "x:i32 y:i32",
  ],
  ["a caught object", `${P} try { throw new P(1); } catch (e) { e.x; }`, "x:i32 y:i32"],
  [
    "a prototype that is replaced after the first object",
    `${P} P.prototype.m = function () { return 1; }; var p = new P(1); P.prototype = { m: function () { return "s"; } }; var q = new P(2); p.m(); q.m();`,
    "x:i32 y:i32",
  ],
  [
    "a method that changes",
    `${P} P.prototype.m = function () { return this.x; }; var p = new P(1); p.m(); P.prototype.m = function () { this.y = "s"; }; p.m(); p.y;`,
    "x:i32 y:dynamic",
  ],
  [
    "a var that is read before it has its value",
    `function P(v) { this.x = v; } function f() { return new P(N); } f().x; var N = 1; f().x;`,
    "x:i32?undefined",
  ],
  [
    "a var that is read after it has its value",
    `function P(v) { this.x = v; } function f() { return new P(N); } var N = 1; f().x;`,
    "x:i32",
  ],
  [
    "start-up helpers",
    `Object.prototype.inherits = function (B) { function I() {} I.prototype = B.prototype; this.prototype = new I(); };
    function A() { this.a = 1; } A.prototype.m = function () { return 1; };
    function P(v) { this.x = v; } P.inherits(A); P.prototype.n = function () { return this.m() + this.x; };
    function R(v) { this.r = v; } R.inherits(A); new P(1).n(); new R("s").m();`,
    "x:i32",
  ],
  [
    "two objects of one start-up constructor call each",
    `function P(run) { this.run = run; } var a = new P(function () { return new Q(1); }), b = new P(function () { return new Q("s"); });
    function Q(v) { this.v = v; } [a, b].forEach(function (p) { p.run().v; });`,
    "run:dynamic",
  ],
  ["exports that take and give numbers", `${P} export function f(n) { return new P(n).x; } f(1);`, "x:dynamic y:i32"],
];

const show = ({
  kind,
  constructors,
  absent,
}: {
  kind: string;
  constructors?: readonly string[];
  absent?: string;
}): string =>
  `${kind === "object" ? `{${constructors!.map((id) => id.split("#")[0]).join("|")}}` : kind}${absent ? `?${absent}` : ""}`;

function fieldsOf(checked: ReturnType<typeof checkSealedLayouts>, name: string): string {
  const [, verdict] = [...checked.layouts.constructors].find(([id]) => id.startsWith(`${name}#`)) ?? [];
  if (verdict?.kind !== "sealed") return verdict?.reason ?? "no constructor";
  return [...verdict.fields]
    .sort((a, b) => Number(b.isInitialized) - Number(a.isInitialized) || (a.key < b.key ? -1 : 1))
    .map(({ key, type, isInitialized }) => `${key}${isInitialized ? "" : "*"}:${show(type)}`)
    .join(" ");
}

describe("#8940 — sealed layouts", () => {
  it.each(OPEN)("leaves a constructor open: %s", (_, source, reason) => {
    const checked = checkSealedLayouts(source);
    expect(checked.verdicts.P).toBe(reason);
    expect(checked.wrong).toEqual([]);
  });

  it.each(SEALED)("knows the fields: %s", (_, source, fields) => {
    // In a script, `this` of a plain call is the global object, whose properties are the script's own names.
    const checked = checkSealedLayouts(`${source}\nexport {};`);
    expect(checked.wrong).toEqual([]);
    expect(checked.thrown).toBeUndefined();
    expect(checked.objects).toBeGreaterThan(0);
    expect(fieldsOf(checked, "P")).toBe(fields);
  });

  it("opens what one file hands to another, and keeps what stays in its file", () => {
    const { verdicts } = layoutsOf({
      "./main.js": `import { Shared, make } from "./lib.js"; new Shared(1).x; var made = make(); made.y = 1; ${P} new P(1).x;`,
      "./lib.js": `export function Shared(x) { this.x = x; } new Shared("s").x;
        function Made() { this.y = 0; } export function make() { return new Made(); }
        function Own(x) { this.x = x; } new Own(1).x;`,
    });
    expect(verdicts).toMatchObject({ Shared: "leaves the program", Made: "leaves the program" });
    expect(verdicts).toMatchObject({ P: "sealed", Own: "sealed" });
  });

  it("claims nothing of several scripts, which share their names", () => {
    const { layouts } = layoutsOf({ "./a.js": `${P} new P(1);`, "./b.js": `import "./a.js"; var p = new P("s");` });
    expect(layouts.constructors.size).toBe(0);
  });

  /** The benchmark sources are not part of the repository. `OCTANE_MODULES` names a folder with `<bench>.module.js`. */
  const folder = process.env.OCTANE_MODULES ?? ".tmp/octane";
  it.each([
    ["richards", 9],
    ["deltablue", 11],
    ["crypto", 9],
  ] as const)(
    "seals the constructors of Octane's %s",
    (bench, sealed) => {
      const file = `${folder}/${bench}.module.js`;
      if (!existsSync(file)) return;
      const checked = checkSealedLayouts(readFileSync(file, "utf8"), "octane_run(1); octane_teardown();");
      expect(checked.wrong).toEqual([]);
      expect(checked.accesses).toBeGreaterThan(100_000);
      expect(Object.values(checked.verdicts).filter((verdict) => verdict === "sealed")).toHaveLength(sealed);
    },
    120_000,
  );
});
