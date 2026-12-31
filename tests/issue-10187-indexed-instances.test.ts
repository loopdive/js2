// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10187: an instance with a struct holds elements too, where code that indexes arrays gets it. */
import { describe, it } from "vitest";
import { check, checkScript } from "./helpers/sealed-programs.js";

/** Code that indexes an array and an instance, and says what it finds. */
const program = (use: string, prototype = ""): string => `
function P(x, y) { this.x = x; this.y = y; }
P.prototype.sum = function () { return this.x + this.y; };
${prototype}
function get(o, i) { return o[i]; }
function set(o, i, v) { o[i] = v; }
function getNamed(o, i) { return o["k" + i]; }
function setNamed(o, i, v) { o["k" + i] = v; }
function test() {
  var out = [], a = [1, 2, 3], p = new P(10, 20), q = new P(1, 2);
  out.push(get(a, 1), getNamed(a, 1));
  set(a, 1, 5);
  setNamed(a, 1, 6);
  ${use}
  return out.join() + "|" + p.sum() + "|" + q.sum() + "|" + get(a, 1) + getNamed(a, 1);
}`;

/** The struct stays. */
const KEPT: Record<string, string> = {
  "nothing under an index": `out.push(get(p, 1), getNamed(p, 0), typeof get(p, 0));`,
  "an element": `set(p, 1, "one"); out.push(get(p, 1), get(p, 2), get(q, 1));`,
  "an element that is stored again": `for (var i = 0; i < 5; i++) set(p, i % 2, i); out.push(get(p, 0), get(p, 1));`,
  "elements of two instances": `set(p, 1, "p"); set(q, 1, "q"); out.push(get(p, 1), get(q, 1));`,
  "a name that ends in a digit": `setNamed(p, 7, "seven"); out.push(getNamed(p, 7), getNamed(q, 7));`,
  "a spelled index": `(out.length ? p : a)[3] = "three"; out.push(get(p, 3), (out.length ? p : a)[3], get(a, 3));`,
  "an index as a text": `function first(o) { return o["0"]; } function put(o) { o["0"] += "+"; return typeof o["0"]; } set(p, 0, "p"); out.push(first(p), first(q), first(a), put(p), put(a), first(p), get(p, 0));`,
  "a field and an element": `p.x = 11; set(p, 0, "zero"); p.y = 21; out.push(p.x, get(p, 0), p.y);`,
  "an instance as an element": `function at(o, i) { return o[i]; } function put(o, i, v) { o[i] = v; } var b = [0]; put(b, 0, p); put(p, 0, q); out.push(at(b, 0).x, at(p, 0).x, at(at(b, 0), 0).y);`,
  "what the prototype has": `P.prototype[2] = "above"; out.push(get(p, 2)); set(p, 2, "own"); out.push(get(p, 2), get(q, 2));`,
  "what the prototype gets later": `set(p, 1, 1); P.prototype[2] = "later"; out.push(get(p, 2), get(q, 2));`,
  "`instanceof` and a method after a store": `set(p, 1, 1); out.push(p instanceof P, p instanceof Object, p instanceof Array, p.sum());`,
  "a compound assignment": `function add(o, i) { o[i] += 1; o[i]++; return --o[i]; } set(p, 1, 4); out.push(add(p, 1), add(q, 1), add(a, 0));`,
  "a logical assignment": `function or(o, i) { o[i] ??= 7; return o[i]; } out.push(or(p, 1), or(p, 1), or(a, 0));`,
  "a target in a pattern": `function two(o, i) { [o[i], o[i + 1]] = ["l", "r"]; } two(p, 0); two(a, 0); out.push(get(p, 0), get(p, 1), get(a, 1));`,
  "an optional access": `function may(o, i) { return o?.[i]; } set(p, 1, "m"); out.push(may(p, 1), may(null, 1), may(a, 0));`,
  "-0, NaN and a fraction": `set(p, -0, "z"); set(p, NaN, "n"); set(p, 0.5, "h"); out.push(get(p, 0), get(p, 0 / 0), get(p, 1 / 2), get(a, 0.5));`,
  "a name that only reads spell": `setNamed(p, 5, "five"); out.push(p.k5, q.k5);`,
  "null and undefined": `for (var v of [null, undefined]) { try { get(v, 1); } catch (e) { out.push(e instanceof TypeError); } try { set(v, 1, 1); } catch (e) { out.push(e instanceof TypeError); } }`,
  "a key that can be any text": `function any(o, k) { return o[k]; } out.push(any(p, ["x", "y"][out.length % 2]), any(a, "length"));`,
  "a prototype for each instance": `function make() { function Q(z) { this.z = z; } Q.prototype[1] = "q"; return new Q(3); } var m = make(); out.push(get(m, 1)); set(m, 1, "own"); out.push(get(m, 1), m.z);`,
};

/** The object is an ordinary one. */
const REFUSED: Record<string, string> = {
  "code that indexes instances alone": `function only(o, i) { o[i] = i; return o[i]; } out.push(only(p, 1), only(q, 1));`,
  "a field that ends in a digit": `p.k3 = "field"; out.push(getNamed(p, 3)); setNamed(p, 3, "again"); out.push(p.k3);`,
  "`for … in`": `set(p, 1, 1); for (var k in p) out.push(k);`,
  "`Object.keys`": `set(p, 1, 1); out.push(Object.keys(p).join(";"));`,
  "`in`": `set(p, 1, 1); out.push(1 in p, 2 in p, "x" in p);`,
  "`hasOwnProperty`": `set(p, 1, 1); out.push(p.hasOwnProperty(1), p.hasOwnProperty(2), Object.hasOwn(p, 1));`,
  "`delete`": `set(p, 1, 1); delete p[1]; out.push(get(p, 1));`,
  "`apply`": `set(p, 0, 4); p.length = 1; out.push(Math.max.apply(null, p));`,
  "`Reflect`": `Reflect.set(p, 1, "r"); out.push(get(p, 1), Reflect.get(p, 1));`,
  "`Object.defineProperty`": `Object.defineProperty(p, 1, { get() { return this.x; } }); out.push(get(p, 1));`,
  "a method of arrays": `p.length = 0; Array.prototype.push.call(p, 8); out.push(get(p, 0), p.length);`,
  "the mark of elements in a prototype": `P.prototype["#elements"] = 1; set(p, 1, "only p"); out.push(get(p, 1), get(q, 1));`,
  "a method under an index": `function call(o, i) { return o[i] && o[i](); } set(p, 1, function () { return this.x; }); set(a, 2, function () { return this.length; }); out.push(call(p, 1), call(a, 2));`,
  "`Object.freeze`": `Object.freeze(p); try { set(p, 1, 1); } catch (e) { out.push(e instanceof TypeError); } out.push(get(p, 1));`,
};

describe("#10187 instances that code indexes", () => {
  it.each(Object.keys(KEPT))("hold %s", (name) =>
    check(program(KEPT[name]!), name.startsWith("a prototype for each") ? ["P", "Q"] : ["P"]),
  );

  it.each(Object.keys(REFUSED))("are ordinary objects with %s", (name) => check(program(REFUSED[name]!), []));

  it("run the accessors of elements", () =>
    check(
      program(
        `set(p, 1, 8); out.push(get(p, 1), p.x);`,
        `Object.defineProperty(P.prototype, 1, { get() { return this.x; }, set(v) { this.x = v; } });`,
      ),
      [],
    ));

  it("run the accessor of a class for an element", () =>
    check(
      `class C { constructor() { this.x = 1; } get 1() { return this.x; } }
function get(o, i) { return o[i]; }
function test() { return get(new C(), 1) + "," + get([5, 6], 1); }`,
      [],
    ));

  it("run the accessor of a name that ends in a digit", () =>
    check(
      `class C { constructor() { this.x = 1; } get k1() { return this.x; } }
function get(o, i) { return o["k" + i]; }
function test() { var c = new C(); return c.k1 + "," + get(c, 1) + "," + get([], 1); }`,
      ["C"],
    ));

  it("are ordinary and fail where the prototype forbids a store", () =>
    check(
      program(
        `P.prototype[1] = "fixed"; Object.freeze(P.prototype); try { set(p, 1, 2); } catch (e) { out.push(e instanceof TypeError); } out.push(get(p, 1));`,
      ),
      [],
    ));

  it("are ordinary and ignore such a store in sloppy code", () =>
    checkScript(
      program(
        `P.prototype[1] = "fixed"; Object.freeze(P.prototype); set(p, 1, 2); set(p, 2, 3); out.push(get(p, 1), get(p, 2));`,
      ),
      [],
    ));
});
