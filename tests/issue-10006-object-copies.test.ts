// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10006) A spread behind other properties, a rest element, `Object.assign` and `Object.entries` of plain objects are
 * done at once by the realm, and answer as the specified steps do.
 */
import { describeBodies, describeRecordPrograms } from "./helpers/object-copy-programs.js";

const DESCRIBE = `const all = (o) => Reflect.ownKeys(o).map((k) => { const d = Object.getOwnPropertyDescriptor(o, k); return String(k) + (d.get || d.set ? "accessor" : String(d.value)) + d.writable + d.enumerable + d.configurable; }).join(";");`;

const SPREADS: Record<string, string> = {
  "keys of both": `const a = { x: 1, y: 2, z: 3 }, b = { y: "b", w: 4 }; return show({ ...a, ...b }) + show({ ...b, ...a }) + show({ q: 0, ...a, ...b, x: 9, ...a });`,
  "indices, names and Symbols": `${DESCRIBE} const s = Symbol("s"), t = Symbol("t"); const a = { b: 1, 7: 2, [s]: 3, 2: 4, a: 5 }; return all({ 5: 0, a: 1, [t]: 2, ...a, 1: 9 });`,
  "deleted ones before": `const a = {}; for (let i = 0; i < 40; i++) a["k" + i] = i; for (let i = 0; i < 40; i += 2) delete a["k" + i]; a.k0 = "again"; return show({ first: 1, ...a }) + show({ ...a });`,
  "a queue": `const q = {}; let s = ""; for (let i = 0; i < 100; i++) { q["k" + i] = i; if (i > 3) delete q["k" + (i - 4)]; if (i % 25 === 9) s += show({ z: 1, ...q }); } return s;`,
  "an accessor of the target": `${DESCRIBE} let log = ""; const o = { get a() { return log += "get"; }, set b(v) { log += "set"; }, ...{ a: 1, b: 2 } }; return all(o) + log;`,
  "a getter in the source": `let log = ""; const a = { p: 1, get q() { log += "q"; delete this.r; return 2; }, r: 3 }; return show({ p: 0, ...a }) + log;`,
  "a prototype in the literal": `const c = { __proto__: { set a(v) { throw 1; } }, z: 1, ...{ a: 1 } }; return show(c) + Object.keys(c).length;`,
  "an own __proto__": `const c = { z: 1, ...JSON.parse('{"__proto__":{"q":1},"a":2}') }; return Object.keys(c).join() + c.q + (Object.getPrototypeOf(c) === Object.prototype);`,
  "many onto many": `const a = {}, b = {}; for (let i = 0; i < 200; i++) { a["k" + i] = i; b["k" + i * 2] = -i; } const c = { ...a, ...b }; c.last = 1; return show(c) + c.k398 + c.k199;`,
};

const RESTS: Record<string, string> = {
  "some left out": `const o = { a: 1, b: 2, c: 3, d: 4 }; const { b, d, ...rest } = o; const { ...all } = o; const { a, zz, ...most } = o; rest.b = "new"; return show(rest) + show(all) + show(most) + show(o) + a + b + d + zz;`,
  "all left out": `const { a, b, ...rest } = { a: 1, b: 2 }; rest.c = 1; return show(rest);`,
  "computed keys": `let log = ""; const k = { toString() { log += "k"; return "b"; } }; const s = Symbol(); const { [k]: x, 5: five, [s]: y, ...rest } = { a: 1, b: 2, 5: 3, 6: 4, [s]: 5 }; return show(rest) + x + five + y + log + Object.getOwnPropertySymbols(rest).length;`,
  "a default that changes the object": `const o = { a: undefined, b: 2, c: 3 }; const { a = (delete o.b, o.d = 4), ...rest } = o; return show(rest) + a;`,
  "the same key twice": `const { a, a: again, ...rest } = { a: 1, b: 2 }; return show(rest) + a + again;`,
  "a copy of a rest": `const step = ({ n, ...rest }) => ({ ...rest, m: n }); let o = { n: 1, keep: 2, too: 3 }; for (let i = 0; i < 6; i++) { o = step({ ...o, n: i }); } return show(o);`,
  parameters: `function f({ a, ...rest }, ...more) { return show(rest) + a + more.length; } return f({ a: 1, b: 2 }, 3) + f("xyz") + f([4, 5]);`,
  "a function call as key": `const { ["a" + "b"]: v, ...rest } = { ab: 1, a: 2, b: 3 }; return show(rest) + v;`,
  "a proxy": `let log = ""; const p = new Proxy({ a: 1, b: 2 }, { get(t, k) { log += String(k); return t[k]; }, getOwnPropertyDescriptor(t, k) { log += "d" + String(k); return Reflect.getOwnPropertyDescriptor(t, k); } }); const { a, ...rest } = p; return show(rest) + a + log;`,
  "null and undefined": `let s = ""; for (const v of [null, undefined]) try { const { a, ...rest } = v; s += "no"; } catch (e) { s += e.constructor.name; } return s;`,
};

const ASSIGNS: Record<string, string> = {
  "onto a new object": `const a = { x: 1, y: 2 }; const r = {}; const c = Object.assign(r, a, null, { y: 3, z: 4 }, undefined, "hi"); return show(c) + (c === r) + show(a);`,
  "keeps attributes": `${DESCRIBE} const t = {}; Object.defineProperty(t, "a", { value: 1, writable: true, enumerable: false, configurable: false }); Object.assign(t, { a: 2, b: 3 }); return all(t);`,
  "a read-only property": `const t = { a: 1, b: 2, c: 3 }; Object.defineProperty(t, "b", { writable: false }); let s = ""; try { Object.assign(t, { a: 5, b: 6, c: 7 }); } catch (e) { s = e.constructor.name; } return show(t) + s;`,
  "a setter that changes the source": `let log = ""; const src = { a: 1, b: 2, c: 3, d: 4 }; const t = { set b(v) { log += "b" + v; src.c = "changed"; delete src.d; } }; Object.assign(t, src); return Object.keys(t).join() + t.a + t.c + t.d + log;`,
  "a setter on the prototype": `let log = ""; class T { set b(v) { log += "b" + v; } get c() { return 1; } } const t = new T(); let s = ""; try { Object.assign(t, { a: 1, b: 2, c: 3 }); } catch (e) { s = e.constructor.name; } return show(t) + log + s;`,
  "a read-only property of the prototype": `const p = Object.freeze({ a: 1 }); const t = Object.create(p); let s = ""; try { Object.assign(t, { z: 1, a: 2 }); } catch (e) { s = e.constructor.name; } return show(t) + s;`,
  "a property of the prototype": `const t = Object.create({ a: 1 }); Object.assign(t, { a: 2, b: 3 }); return show(t) + Object.getPrototypeOf(t).a;`,
  "a setter of Object.prototype": `let log = ""; Object.defineProperty(Object.prototype, "zz", { set(v) { log += v; }, configurable: true }); const c = Object.assign({}, { y: 1, zz: 5 }); delete Object.prototype.zz; return show(c) + log;`,
  "a prototype that is a proxy": `let log = ""; const t = Object.create(new Proxy({}, { set(o, k, v, r) { log += k; return Reflect.set(o, k, v, r); } })); Object.assign(t, { a: 1, b: 2 }); return show(t) + log;`,
  "a prototype that is an array or a string": `const t = Object.assign(Object.create([1, 2]), { 0: "x", length: 9 }); let s = ""; try { Object.assign(Object.create(new String("ab")), { 5: 1, 1: "q" }); } catch (e) { s = e.constructor.name; } return show(t) + s;`,
  "an own __proto__": `const c = Object.assign({}, JSON.parse('{"a":1,"__proto__":{"q":7}}')); return Object.keys(c).join() + c.q;`,
  "names of Object.prototype": `const c = Object.assign({}, { toString: 1, constructor: 2, hasOwnProperty: 3 }); return Object.keys(c).join() + c.toString + c.constructor + c.hasOwnProperty;`,
  "frozen, sealed, not extensible": `let s = ""; for (const mark of [Object.freeze, Object.seal, Object.preventExtensions]) { const t = mark({ a: 1 }); for (const src of [{ a: 2 }, { b: 3 }, {}]) try { Object.assign(t, src); s += show(t); } catch (e) { s += e.constructor.name; } } return s;`,
  "a later index that is refused": `let s = ""; for (const t of [Object.create(Object.freeze({ 0: 1 })), Object.defineProperty({ b: "old", 0: 1 }, 0, { writable: false })]) { try { Object.assign(t, { b: "new", 0: 2, c: 3 }); } catch (e) { s += e.constructor.name; } s += show(t); } return s;`,
  "a setter that sees the order": `let log = ""; const s = Symbol("s"); const look = (o) => { log += Reflect.ownKeys(o).map(String).join("|") + String(o.b) + String(o[s]) + ";"; }; Object.assign({ set 0(v) { look(this); } }, { b: 1, 0: 2 }); Object.assign({ set a(v) { look(this); } }, { [s]: 1, a: 2 }); return log;`,
  "no property": `const f = Object.freeze({ a: 1 }); return show(Object.assign({ b: 1 }, {})) + show(Object.assign(f, {})) + (Object.assign(f, {}) === f);`,
  "onto itself": `const a = { x: 1, 3: 2 }; return show(Object.assign(a, a)) + show(Object.assign(a, a, { ...a, y: 1 }));`,
  "other targets": `const f = function () {}; Object.assign(f, { a: 1 }); const l = Object.assign([1, 2], { 1: "x", 3: "y" }); const n = Object.assign(5, { a: 1 }); const m = Object.assign(new Map(), { k: 1 }); return f.a + l.join() + l.length + typeof n + n.a + m.k + m.size;`,
  "other sources": `class P { constructor() { this.own = 1; } get no() { return 2; } } return show(Object.assign({}, new P(), [7, 8], new String("ab"), true, 5)); `,
  "options of an instance": `class Q { constructor(o) { this.size = 1; this.name = "q"; Object.assign(this, o); } both() { return this.size + this.name; } } return new Q({ size: 5, extra: 1 }).both() + show(new Q({ name: "z" }));`,
  "Object.create(null)": `const c = Object.assign(Object.create(null), { a: 1, toString: 2 }); return Object.keys(c).join() + c.toString;`,
  "a list of sources": `const all = [{ a: 1 }, { b: 2 }, { a: 3 }]; return show(Object.assign({}, ...all)) + show(all.reduce((x, y) => Object.assign(x, y), {}));`,
  many: `const t = {}; for (let r = 0; r < 5; r++) { const o = {}; for (let i = 0; i < 60; i++) o["k" + (i * r)] = r; Object.assign(t, o); } return show(t);`,
};

const ENTRIES: Record<string, string> = {
  "keys and values": `const o = { b: 1, a: "x", c: undefined, d: null, e: -0 }; return Object.entries(o).map(([k, v]) => k + (Object.is(v, -0) ? "-0" : v)).join() + Object.entries({}).length;`,
  "each pair is an array": `const e = Object.entries({ a: 1, b: 2 }); const p = e[0]; p.push(3); p[0] = "z"; e.push(p); return e.length + JSON.stringify(e) + Array.isArray(p) + p.length + (e[1] !== p) + (Object.getPrototypeOf(p) === Array.prototype);`,
  "indices and Symbols": `return JSON.stringify(Object.entries({ b: 1, 2: 2, [Symbol()]: 3, 1: 4 }));`,
  "getters, deleted, not enumerable": `const o = { a: 1, get b() { delete this.c; return 2; }, c: 3 }; const p = { a: 1, b: 2, c: 3 }; delete p.a; p.a = 4; Object.defineProperty(p, "b", { enumerable: false }); return JSON.stringify(Object.entries(o)) + JSON.stringify(Object.entries(p));`,
  "back and forth": `const o = { a: 1, b: 2, c: 3 }; return show(Object.fromEntries(Object.entries(o).map(([k, v]) => [k + k, v * 2]))) + [...new Map(Object.entries(o)).keys()].join();`,
  sorted: `const o = { x: 3, y: 1, z: 2 }; return Object.entries(o).sort((p, q) => p[1] - q[1]).map((p) => p[0]).join() + Object.entries(o).flat().join();`,
  "other values": `return JSON.stringify(Object.entries("ab")) + JSON.stringify(Object.entries([5, , 6])) + Object.entries(3).length;`,
};

describeBodies("#10006 spreads", SPREADS);
describeBodies("#10006 rest elements", RESTS);
describeBodies("#10006 Object.assign", ASSIGNS);
describeBodies("#10006 Object.entries", ENTRIES);

describeRecordPrograms(
  "#10006 programs with records",
  `
function all(o) { put(JSON.stringify(Object.entries(o))); }
for (var round = 0; round < 4; round++) {
  var p = make("pair", round, 2), r = make("row"), list = [p, r, { a: 1 }, {}];
  for (var i = 0; i < list.length; i++) {
    var o = list[i], { a, f2, ...rest } = o;
    show(rest); put(a); put(f2);
    show({ z: i, ...o }); show({ ...o, ...p, ...rest }); show(Object.assign({}, o, rest)); all(o);
    Object.assign(make("pair", 7, 8), o); show(Object.assign(make("row"), o, { f1: "new", more: i }));
    var q = Object.assign(make("pair", 7, 8), { a: 5 }); put(q.sum()); q.c = 1; show(q);
    Object.assign(o, { b: "old", k: i }); show(o); all(rest);
  }
}
`,
);
