// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10751: an instance keeps its struct where a read, which arrays reach as well, computes the name of the property. */
import { describe, expect, it } from "vitest";
import { answerAndTextOf, check, checkLiterals, checkScript, engineAnswerOf } from "./helpers/sealed-programs.js";

/** Code that reads an array and an instance under keys that can be any name. */
const program = (use: string, before = ""): string => `
function P(x, y) { this.x = x; this.y = y; }
P.prototype.sum = function () { return this.x + this.y; };
${before}
function any(o, k) { return o[k]; }
function test() {
  var out = [], a = [1, 2, 3], p = new P(10, 20), q = new P(1, "two");
  out.push(any(a, 1), any(a, "length"), any(p, ["x", "y"][out.length % 2]), any(q, "y"));
  ${use}
  return out.join() + "|" + p.sum() + "|" + q.sum();
}`;

/** The struct stays. */
const KEPT: Record<string, string> = {
  "a name that no field has": `out.push(any(p, "z"), any(p, ""), any(p, "X"), any(p, "x "));`,
  "a method": `out.push(any(p, "sum") === P.prototype.sum, any(q, "sum") === any(p, "sum"));`,
  "what every object has": `out.push(any(p, "constructor") === P, any(p, "toString") === Object.prototype.toString, any(p, "hasOwnProperty") === any(a, "hasOwnProperty"));`,
  "`__proto__`": `out.push(any(p, "__proto__") === P.prototype, any(any(p, "__proto__"), "__proto__") === Object.prototype, any(a, "__proto__") === Array.prototype);`,
  "a key with a conversion, which runs once": `var n = 0, k = { toString() { n++; return "y"; } }; out.push(any(p, k), n, any(a, { toString() { n++; return "2"; } }), n);`,
  "a key that `valueOf` or `Symbol.toPrimitive` converts": `out.push(any(p, { toString: null, valueOf() { return "x"; } }), any(p, { [Symbol.toPrimitive](hint) { return hint === "string" ? "y" : "x"; } }));`,
  "a key whose conversion throws": `try { any(p, { toString() { throw new Error("key"); } }); } catch (e) { out.push(e.message); } try { any(p, Object.create(null)); } catch (e) { out.push(e instanceof TypeError); }`,
  "null and undefined before the key converts": `var n = 0, k = { toString() { n++; return "x"; } }; for (var v of [null, undefined]) try { any(v, k); } catch (e) { out.push(e instanceof TypeError, n); }`,
  "an array as the key": `out.push(any(p, ["x"]), any(p, [["y"]]), any(p, []));`,
  "a symbol": `var s = Symbol("s"); out.push(any(p, s), any(p, Symbol.iterator), typeof any(a, Symbol.iterator)); P.prototype[s] = "above"; out.push(any(p, s));`,
  "numbers, Booleans and nothing as keys": `for (var k of [0, -0, 1.5, NaN, Infinity, 1e21, true, null, undefined, 7n]) out.push(any(p, k), any(a, k));`,
  "what the prototype gets later": `out.push(any(p, "later")); P.prototype.later = 1; Object.prototype.last = 2; out.push(any(p, "later"), any(p, "last"), any(a, "last"));  delete Object.prototype.last;`,
  "a field that changes": `for (var i = 0; i < 3; i++) { p.x = i; out.push(any(p, "x")); } p.x = 10; q.y = null; out.push(any(q, "y")); q.y = undefined; out.push(any(q, "y"));`,
  "an optional access": `function may(o, k) { return o?.[k]; } out.push(may(p, "x"), may(null, "x"), may(a, "length"), may(undefined, "y"));`,
  "a text from parts": `function part(o, k) { return o["" + k]; } out.push(part(p, "x"), part(a, "length"), part(p, "sum") === P.prototype.sum);`,
  "a key that starts with a known text": `function get(o, k) { return o["x" + k]; } out.push(get(p, ""), get(p, "y"), get(a, ""));`,
};

/** The object is an ordinary one. */
const REFUSED: Record<string, string> = {
  "code that reads instances alone": `function only(o, k) { return o[k]; } for (var k of "x y".split(" ")) out.push(only(p, k), only(q, k));`,
  "a store under any name": `function set(o, k, v) { o[k] = v; } for (var k of "x z".split(" ")) { set(p, k, 5); set(a, k, 7); } out.push(p.x, any(p, "z"), any(a, "x"));`,
  "an update under any name": `function add(o, k) { return o[k]++; } out.push(add(p, "x"), add(a, 0), p.x, a[0]);`,
  "a store of an element beside it": `function set(o, i) { o[i] = "e"; } set(p, 1); set(a, 1); out.push(any(p, 1), any(p, "#elements"), any(p, "__proto__") === P.prototype);`,
  "`delete` under any name": `function drop(o, k) { return delete o[k]; } drop(p, "x"); drop(a, 0); out.push(any(p, "x"), any(a, 0)); p.x = 10;`,
  "`in` under any name": `function has(o, k) { return k in o; } out.push(has(p, "x"), has(p, "z"), has(a, 0));`,
  "a call of what it finds": `function call(o, k) { return o[k](); } out.push(call(p, "sum"), call(a, "join"));`,
  "`for … in`": `for (var k in p) out.push(any(p, k));`,
  "another getter of `__proto__`": `var was = Object.getOwnPropertyDescriptor(Object.prototype, "__proto__"); Object.defineProperty(Object.prototype, "__proto__", { get() { return "mine"; }, configurable: true }); out.push(any(p, "__proto__"), any(a, "__proto__")); Object.defineProperty(Object.prototype, "__proto__", was); out.push(any(p, "__proto__") === P.prototype);`,
};

describe("#10751 instances that code reads under computed names", () => {
  it.each(Object.keys(KEPT))("keep their structs with %s", (name) => check(program(KEPT[name]!), ["P"]));

  it.each(Object.keys(REFUSED))("are ordinary objects with %s", (name) => check(program(REFUSED[name]!), []));

  it("run getters with the instance as `this`", () =>
    check(
      `class A { constructor() { this.n = 4; } get twice() { return this.n * 2; } set only(v) { this.n = v; } }
class B extends A { constructor() { super(); this.m = 5; } get both() { return this.n + this.m; } }
function any(o, k) { return o[k]; }
function test() {
  var out = [], b = new B(), a = new A();
  for (var k of ["twice", "both", "only", "n", "m"]) out.push(any(a, k), any(b, k), any([1], k));
  b.only = 9; out.push(any(b, "twice"));
  return out.join();
}`,
      ["A", "B"],
    ));

  it("are ordinary where a symbol names a getter, which no name compares with", () =>
    check(
      `var s = Symbol("s");
class G { constructor() { this.n = 3; } get [s]() { return this.n; } }
function any(o, k) { return o[k]; }
function test() { var g = new G(); return [any(g, s), any([4], 0), any(g, "n"), g.n].join(); }`,
      [],
    ));

  it.each([
    ["called", `any(p, "hasOwnProperty").call(p, "x")`],
    ["bound", `any(p, "hasOwnProperty").bind(p)("x")`],
    ["kept in a variable", `(function () { var f = any(p, "isPrototypeOf"); return f.call(P.prototype, p); })()`],
    ["called back", `["x", "z"].filter(any(p, "hasOwnProperty"), p).length === 1`],
  ])("are ordinary where a method of every object that such a read finds is %s", (_, use) =>
    check(
      `class P { constructor(x) { this.x = x; } }
function any(o, k) { return o[k]; }
function test() { var p = new P(1); return (${use} ? "yes" : "no") + any([5], 0) + p.x; }`,
      [],
    ),
  );

  it("are ordinary where a spread list hands a built-in on that looks into them", () =>
    check(
      `class P { constructor(x) { this.x = x; } }
function test() {
  var p = new P(1), list = [];
  list.push(Object.prototype.isPrototypeOf);
  list.push(P.prototype);
  return [p].map(...list).join() + p.x;
}`,
      [],
    ));

  it("tell the classes and the types of their fields apart", () =>
    check(
      `class A { constructor() { this.v = 1; this.w = true; } }
class B { constructor(v) { this.w = "w"; this.v = v; } }
class C { constructor() { this.u = null; } }
function any(o, k) { return o[k]; }
function test() {
  var out = [];
  for (var o of [new A(), new B(new A()), new C(), [7], new B(-0)]) for (var k of ["u", "v", "w"]) {
    var found = any(o, k);
    out.push(typeof found, found instanceof A ? found.v : Object.is(found, -0) ? "-0" : found);
  }
  return out.join();
}`,
      ["A", "B", "C"],
    ));

  it("find fields of literals, and none of a private name", () =>
    checkLiterals(
      `class K { #x = 1; constructor() { this.x = 2; } own() { return this.#x; } }
function any(o, k) { return o[k]; }
function test() {
  var o = { name: "o", x: 3 }, k = new K();
  return [any(o, "name"), any(o, "x"), any(k, "x"), any(k, "#x"), k.own(), any(["l"], 0), any(o, "__proto__") === Object.prototype].join();
}`,
      [`{ name: "o", x: 3 }`],
    ));

  it("are ordinary where the reads have too many fields to compare with", () => {
    const fields = Array.from({ length: 101 }, (_, i) => `this.f${i}x = ${i};`).join(" ");
    const source = (reads: number): string => `function P() { ${fields} }
${Array.from({ length: reads }, (_, i) => `function any${i}(o, k) { return o[k]; }`).join("\n")}
function test() {
  var p = new P(), out = [];
  ${Array.from({ length: reads }, (_, i) => `out.push(any${i}(p, "f7x"), any${i}(p, "f100x"), any${i}([1], 0));`).join("\n  ")}
  return out.join();
}`;
    return check(source(2), ["P"]).then(() => check(source(3), []));
  });

  it("keep them in sloppy code", () => checkScript(program(KEPT["what every object has"]!), ["P"]));

  it("compare the key with the names of the fields", async () => {
    const source = program("");
    const { answer, text } = await answerAndTextOf(source, "any");
    expect(answer).toBe(engineAnswerOf(source));
    expect(text).toMatch(/struct\.get/);
  });
});

/** What an interpreter does: values of the program that it runs meet those of its own. */
const interpreter = (use: string, before = ""): string => `
class Scope { constructor(parent) { this.parent = parent; this.vars = new Map(); } }
${before}
function value(node, scope) {
  switch (node.type) {
    case "Value": return node.value;
    case "Name": return scope.vars.get(node.name);
    case "Index": return value(node.object, scope)[value(node.index, scope)];
    case "Code": return { body: node.body, scope: scope };
  }
}
function test() {
  var scope = new Scope(null), out = [];
  var name = (text) => ({ type: "Name", name: text }), literal = (v) => ({ type: "Value", value: v });
  var at = (o, i) => value({ type: "Index", object: o, index: i }, scope);
  scope.vars.set("list", [1, [2, 3], "text"]);
  scope.vars.set("code", value({ type: "Code", body: "b" }, scope));
  out.push(at(name("list"), literal(0)), at(name("list"), literal("length")), at(name("list"), literal(2)));
  ${use}
  return out.join();
}`;

describe("#10751 the values of an interpreter", () => {
  it.each([
    ["alone", ``],
    [
      "with an array that gets one of its arguments",
      `var args = [at(name("list"), literal(1)), 4]; args[0].push(args[1]); out.push(args[0].length, args[0][2]);`,
    ],
    [
      "as operands",
      `out.push(at(name("list"), literal(0)) + 1, value(name("code"), scope) + "", value(name("list"), scope) + "");`,
    ],
    [
      "in a map",
      `var m = new Map(); m.set(at(name("list"), literal(1)), at(name("list"), literal(2))); out.push(m.get(at(name("list"), literal(1))), m.has(1));`,
    ],
  ])("leave its scopes structs %s", (_, use) => check(interpreter(use), ["Scope"]));

  it.each([
    ["Array", `Map.prototype.toString = Array.prototype.join; Map.prototype.length = 2;`],
    ["the file", `Map.prototype.toString = function () { return "map " + this.size; };`],
  ])("give a map the text that a method of %s makes", async (_, before) => {
    const source = interpreter(
      `out.push(scope.vars + "", value(name("code"), scope) + "", [scope.vars] + "");`,
      before,
    );
    const { answer } = await answerAndTextOf(source, "test");
    expect(answer).toBe(engineAnswerOf(source));
  });

  it("follow what a function gets that `Array.prototype.push` keeps in `Array.prototype`", async () => {
    const source = interpreter(
      `Array.prototype.push.call(Array.prototype, scope); out.push(Array.prototype.length, [][0] === scope, Array.prototype + ""); Array.prototype.length = 0;`,
    );
    const { answer } = await answerAndTextOf(source, "test");
    expect(answer).toBe(engineAnswerOf(source));
  });
});
