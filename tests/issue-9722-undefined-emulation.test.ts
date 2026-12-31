// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9722) The object with the [[IsHTMLDDA]] internal slot that `$262.IsHTMLDDA` holds: node's own (`%GetUndetectable()`)
// gives the expected answers. And what its tests need besides: a function as the prototype of a literal or a class.
import { setFlagsFromString } from "node:v8";
import { createContext, runInContext } from "node:vm";
import { expect, it } from "vitest";
import { PRELUDE } from "./helpers/two-realms.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

function undetectable(): unknown {
  setFlagsFromString("--allow-natives-syntax");
  try {
    return new Function("return %GetUndetectable();")();
  } finally {
    setFlagsFromString("--no-allow-natives-syntax");
  }
}
/** One object for all reads, as a realm has. */
const emulation = undetectable();
const inNode = (source: string): string =>
  String(
    runInContext(
      `(function () {\n${source}\nreturn out;\n})()`,
      createContext({ __js2wasm_emulates_undefined: () => emulation }),
    ),
  );
const agrees = (body: string) => agreesWithNode(`${PRELUDE}\n${body}`, true, runnerOptions(), inNode);

const VALUES = `var out = "";
function add(name, v) { out += name + "=" + String(v) + "\\n"; }
var dda = $262.IsHTMLDDA;
function plain() { return null; }
function kindOf(v) { return typeof v; }
function isTrue(v) { if (v) return "true"; else return "false"; }
function loose(a, b) { return [a == b, b == a, a != b, b != a].join(); }
`;

it.each([
  [
    "typeof",
    `add("texts", [typeof dda, kindOf(dda), kindOf(plain), kindOf(undefined), kindOf({})]);
function compare(v) { return [typeof v === "undefined", typeof v !== "undefined", typeof v === "function", typeof v !== "function", typeof v === "object"].join(); }
add("comparisons", [compare(dda), compare(plain), compare(undefined), compare(null), compare(1)].join(" "));
function choose(v) { switch (typeof v) { case "function": return "f"; case "undefined": return "u"; default: return "d"; } }
add("switch", [choose(dda), choose(plain), choose(undefined), choose("")]);
function after(v) { if (typeof v === "undefined") return [v === undefined, v === dda, v == null, v === dda && v()].join(); return "no"; }
add("inside", [after(dda), after(undefined), after(plain)].join(" "));`,
  ],
  [
    "truth",
    `add("not", [!dda, !!dda, !plain, !!plain, Boolean(dda), isTrue(dda), isTrue(plain), isTrue(undefined)]);
add("choice", [dda ? 1 : 2, (dda || 3), (dda && 3) === dda, (dda ?? 3) === dda]);
var or = dda, and = dda, nullish = dda; or ||= 4; and &&= 4; nullish ??= 4;
add("assignment", [or, and === dda, nullish === dda]);
function falseArm(v) { if (!v) return [v === dda, typeof v, v == null, v === null, v === undefined].join(); return "true"; }
add("false arm", [falseArm(dda), falseArm(plain), falseArm(0)].join(" "));
var n = 0; while (dda) { n++; break; } do { n += 10; } while (dda); for (; dda; ) { n++; break; } add("loops", n);
add("built-ins", [[1, 2].filter(function () { return dda; }).length, [1].some(function () { return dda; }), [1].every(function () { return dda; }), [1].find(function () { return dda; })]);
var made = Object.defineProperty({}, "x", { value: 1, writable: dda, enumerable: dda });
var d = Object.getOwnPropertyDescriptor(made, "x"); add("descriptor", [d.writable, d.enumerable]);`,
  ],
  [
    "equality",
    `add("nullish", [loose(dda, undefined), loose(dda, null), loose(plain, null), loose(undefined, null)].join(" "));
add("literal", [dda == null, null != dda, dda == undefined, dda === undefined, dda === null, plain == null]);
var other = dda; add("itself", [loose(dda, other), dda === other, dda !== other, Object.is(dda, undefined)].join(" "));
add("others", [loose(dda, 0), loose(dda, ""), loose(dda, false), loose(dda, {}), loose(dda, plain)].join(" "));
function strict(v) { switch (v) { case undefined: return "u"; case null: return "n"; case dda: return "dda"; } }
add("switch", [strict(dda), strict(undefined), strict(null)]);
var { x = 1 } = { x: dda }; var [y = 1] = [dda]; add("defaults", [x === dda, y === dda, (function (z = 1) { return z; })(dda) === dda]);
add("optional", [dda?.() === null, [dda].indexOf(undefined), [undefined].includes(dda)]);`,
  ],
  [
    "other ways to it",
    `var { IsHTMLDDA } = $262, host = $262, proxy = new Proxy(dda, {});
add("names", [typeof IsHTMLDDA, !host.IsHTMLDDA, $262["IsHTMLDDA"] == null, IsHTMLDDA === $262.IsHTMLDDA]);
add("a proxy of it", [typeof proxy, typeof proxy === "function", typeof proxy !== "undefined", kindOf(new Proxy(proxy, {})), !proxy, proxy == null]);`,
  ],
  ["a call", `add("answers", [dda(), dda(""), [1].map(dda)[0]]);`],
])("%s", async (_, body) => agrees(VALUES + body), 600_000);

it("a program without a read of it carries nothing of it", async () => {
  const wat = async (body: string) =>
    (await compileAfterRpc(`${PRELUDE}\n${body}`, { ...runnerOptions(), emitWat: true })).wat;
  expect(await wat("if (!$262.global) throw 1;")).not.toContain("undefined_emulation");
  expect(await wat("if ($262.IsHTMLDDA) throw 1;")).toContain("undefined_emulation");
}, 600_000);

it.each([
  [
    "a class whose parent's `prototype` is a function",
    `function Parent() { this.made = true; }
function link(a) { return a; }
link.shared = "s"; link.greet = function () { return "hi " + this.made; };
Parent.prototype = link;
class Child extends Parent { own() { return this.greet() + this.shared; } get twice() { return this.shared + this.shared; } static make() { return new this(); } }
var c = new Child();
add("reads", [c.own(), c.twice, c.made, c.shared, c.name, c.length, c.none]);
add("chain", [c instanceof Child, c instanceof Parent, c instanceof Function, Object.getPrototypeOf(Child.prototype) === link, Object.getPrototypeOf(c) === Child.prototype]);
add("in", ["shared" in c, "own" in c, "apply" in c, "none" in c, Object.keys(c)]);
class Grand extends Child { own() { return "g" + super.own(); } }
var g = Grand.make(); add("grandchild", [g.own(), g instanceof Child, g.shared, Object.getPrototypeOf(Grand.prototype) === Child.prototype]);
c.shared = "mine"; add("write", [c.shared, link.shared, c.own()]);`,
  ],
  [
    "a literal whose `__proto__` is a function or a proxy",
    `function f(a, b) {} f.extra = 5;
var o = { __proto__: f, own: 1 };
add("reads", [o.own, o.extra, o.length, o.name, o.none, typeof o, Object.getPrototypeOf(o) === f, o instanceof Function]);
add("keys", [Object.keys(o), "extra" in o, "call" in o]);
function local() { var l = { __proto__: f, z: 2 }; l.w = 3; return [l.z, l.w, l.extra, JSON.stringify(l)].join(); }
add("local", local());
add("anonymous", [Object.getPrototypeOf({ __proto__: function () {} }).name === "", Object.getPrototypeOf({ __proto__: class {} }).name === "", Object.getPrototypeOf({ "__proto__": () => 1 }).name === "", { ["__proto__"]: function () {} }.__proto__.name]);
var log = [], p = new Proxy({ base: "b" }, { get: function (t, k) { log.push(String(k)); return t[k]; } });
var q = { __proto__: p, own: 1 }; add("proxy", [q.own, q.base, q.none, log]);
var r = { __proto__: q, more: 2 }; add("above", [r.more, r.own, r.base, Object.getPrototypeOf(r) === q]);
function Of() {} Of.prototype = p; class Below extends Of { m() { return this.base; } } add("class below a proxy", [new Below().m(), new Below().base]);
var h = Object.create(f); h.y = 6; var s = { __proto__: h, z: 1 }; Of.prototype = h; class Heir extends Of {} add("below an heir of a function", [s.extra, s.y, s.z, Object.getPrototypeOf(s) === h, new Heir().extra, new Heir().y]);`,
  ],
])(
  "%s",
  async (_, body) =>
    agreesWithNode(
      `var out = "";\nfunction add(name, v) { out += name + "=" + String(v) + "\\n"; }\n${body}`,
      true,
      runnerOptions(),
    ),
  600_000,
);
