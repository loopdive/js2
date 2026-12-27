// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { watCallTargets, watFunction } from "./helpers/wat-functions.js";

/** Literals whose values need code of their own. No program here proves the types of its values. */
const literals = `
function read(o, key) { return o[key]; }
function token(o, at) {
  var next = read(o, "next");
  return { type: at > 1 ? "word" : o.kind, start: at, end: at + next.length, value: next.slice(at) };
}
function nested(o) {
  return { outer: { a: o.x + 1, b: { deep: o.y || "none" } }, list: [{ i: o.x }, { i: o.y }], last: { a: o.x, a2: { z: o.y } } };
}
function wide(o) {
  return { a: o.x, b: o.y, c: o.x + 1, d: o.y + 1, e: o.x + 2, f: o.y + 2, g: o.x + 3, h: o.y + 3, i: o.x + 4,
    j: o.y + 4, k: o.x + 5, l: o.y + 5 };
}
`;
const show = "out += JSON.stringify(";

const programs: Record<string, string> = {
  "computed values": `${literals}
var out = "";
for (var i = 0; i < 4; i++) ${show}token({ kind: i ? "space" : 1, next: "abcdef" }, i)) + ";";
for (var i = 0; i < 3; i++) ${show}nested({ x: i ? i : "s", y: i > 1 ? null : i })) + ";";
var w = wide({ x: 1, y: "z" });
out += Object.keys(w).join() + JSON.stringify(w);
w.m = 1; delete w.c; w.c = 2;
out += Object.keys(w).join() + ("c" in w) + w.l;`,
  "the order of effects, and values that throw": `
var out = "";
function note(name, value) { out += name; if (value === "stop") throw new Error(name); return value; }
function make(a, b, c) { return { a: note("a", a), b: a === 2 ? note("b2", b) : { c: note("b", b) }, d: note("d", c) }; }
${show}make(1, 2, 3)); ${show}make(2, 2, 3));
for (var bad of [["stop", 1, 1], [1, "stop", 1], [2, "stop", 1], [1, 1, "stop"]])
  try { make(bad[0], bad[1], bad[2]); } catch (e) { out += "!" + e.message; }`,
  "a variable that the literal replaces": `
var out = "";
function step(n, use) {
  var last = { n: 0, before: null };
  for (var i = 1; i < n; i++) {
    last = { n: last.n + i, before: use(last), again: { n: last.n } };
    if (last.n > 7) break;
  }
  return last;
}
${show}step(6, function (o) { return o.n; }));
${show}step(3, function (o) { return [o.n, o.before]; }));`,
  "a handler in the same function": `
var out = "";
function risky(f) {
  var o = { a: "old" };
  try { o = { a: f(1), b: f(2), c: { d: f(3) } }; } catch (e) { out += e; }
  var after = { was: o.a, all: f(0) };
  try { return { a: f(4), o: o, after: after }; } finally { out += JSON.stringify(o); }
}
for (var at = 1; at < 6; at++)
  try { ${show}risky(function (n) { if (n === at) throw "at" + n; return n; })); } catch (e) { out += "outer" + e; }`,
  "generators and asynchronous functions": `
var out = "";
function* parts(o) { var made = { a: yield o.x, b: o.x + 1, c: yield { k: o.x, m: yield "in" } }; yield made; }
var it = parts({ x: 5 });
for (var sent of [0, "first", "second", "third", 1]) ${show}it.next(sent));
async function later(o) { return { a: await o.x, b: [await 2], c: o.x }; }
later({ x: 7 }).then(function (v) { ${show}v); });`,
  "keys that are not plain ones": `
var out = "";
Object.defineProperty(Object.prototype, "held", { set: function () { out += "setter"; }, configurable: true });
function mixed(o, k) {
  return { a: o.x + "1", [k]: o.x, held: o.x + "2", a: o.x + "3", get g() { return this.a; }, ...o, z: o.x + "4",
    __proto__: { inherited: o.x + "5" }, m() { return super.inherited; }, last: o.x + "6" };
}
var made = mixed({ x: 1, y: 2 }, "key");
out += Object.keys(made).join() + JSON.stringify(made) + made.inherited + made.m() + made.g;
out += JSON.stringify(Object.getOwnPropertyDescriptors({ p: made.x + 1, q: made.y + 1 }));
delete Object.prototype.held;`,
  "class fields beside literals": `
var out = "";
class Node {
  kind = "node"; from = 0; to = 0; next = null;
  place = { from: String(this.kind), keys: { all: Object.keys(this).join() } };
  constructor(o) { this.copy = { a: o.x + 1, b: { c: o.y + 1, self: this.place.from }, d: o.x + 2 }; }
}
${show}new Node({ x: 1, y: "s" })); ${show}new Node({ x: "t", y: null }));`,
  "a literal with many keys": `
var out = "";
function many(o) { return { ${Array.from({ length: 40 }, (_, at) => `k${at}: o.x + ${at}`).join(", ")} }; }
var big = many({ x: "v" });
out += Object.keys(big).join() + big.k0 + big.k31 + big.k32 + big.k39 + ("k40" in big);
delete big.k3; big.k3 = 1; big.more = 2;
out += JSON.stringify(big);`,
};

describe("#10005 object literals with computed values", () => {
  for (const backend of ["wasmgc", "linear"] as const)
    for (const [name, source] of Object.entries(programs))
      it(`${name} (${backend})`, async () => {
        await agreesWithNode(source, true, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut);
      });

  for (const backend of ["wasmgc", "linear"] as const)
    it(`build their tables in one step, but not where a handler could see them (${backend})`, async () => {
      const source = `${programs["computed values"]}
function caught(o) { try { return { a: o.x, b: o.y }; } catch (e) { out += e; } }
out += JSON.stringify(caught({ get x() { return ++out.length; }, y: 2 }));`;
      const options = { ...runnerOptions(), ...laneOptions(backend), emitWat: true };
      const { wat, errors } = await compileAfterRpc(source, options);
      expect(errors.filter((e) => e.severity !== "warning")).toEqual([]);
      const definitions = (name: string) =>
        watCallTargets(wat!, watFunction(wat!, name)).filter((call) => call === "__ordinary_object_define_data").length;
      expect(["token", "nested", "wide", "caught"].map(definitions)).toEqual([0, 0, 0, 2]);
    });
});
