// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10025) `slice`, `concat`, `splice`, a spread in an array or a call, and the lists built-ins make of an iterable copy
 * a dense array at once, and answer as the specified steps do.
 */
import { describeBodies } from "./helpers/object-copy-programs.js";

/** Each index of an array, `-` for a hole, and its length. */
const SHOW = `const list = (a) => { let s = "["; for (let i = 0; i < a.length; i++) s += (i in a ? typeof a[i] + (Object.is(a[i], -0) ? "-0" : String(a[i])) : "-") + ","; return s + "]" + a.length; };`;
const MIXED = `const a = [1, "b", undefined, null, -0, NaN, true, 2.5];`;
const bodies = (source: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(source).map(([name, body]) => [name, `${SHOW} ${body}`]));

const SLICES = bodies({
  "every kind of value": `${MIXED} return list(a.slice()) + list(a.slice(2)) + list(a.slice(-3, -1)) + list(a.slice(5, 2)) + list(a.slice(3, 99)) + list([].slice());`,
  "the copy is another array": `const a = [1, 2, 3], c = a.slice(); c.push(4); c[0] = 9; a.pop(); return list(a) + list(c) + (c !== a) + Array.isArray(c);`,
  "fractions and wrong bounds": `const a = [1, 2, 3, 4]; return list(a.slice(1.9, 3.9)) + list(a.slice(NaN, "2")) + list(a.slice(-Infinity, Infinity)) + list(a.slice(undefined, null));`,
  "holes and inherited elements": `const a = [1, , 3], b = [1, 2]; b.length = 5; Array.prototype[1] = "proto"; const s = list(a.slice()) + a.slice().hasOwnProperty(1) + list(b.slice()) + list(b.slice(0, 2)) + list(b.slice(1, 4)); delete Array.prototype[1]; return s + list(a.slice()) + list(b.slice());`,
  "getters and attributes": `let log = ""; const a = [1, 2, 3]; Object.defineProperty(a, 1, { get() { log += "get"; a.length = 2; return 7; }, configurable: true }); const f = Object.freeze([1, 2]).slice(); f.push(3); f[0] = 0; return list(a.slice()) + log + list(f);`,
  "a bound that changes the array": `const a = [1, 2, 3, 4]; const s = list(a.slice({ valueOf() { a.length = 2; return 0; } })); const b = [1, 2]; return s + list(b.slice(0, { valueOf() { b.push(3); return 9; } }));`,
  "another species": `class L extends Array { sum() { let s = 0; for (const x of this) s += x; return s; } } const l = L.from([1, 2, 3]); const s = l.slice(1); const other = [1, 2]; other.constructor = { [Symbol.species]: function (n) { this.n = n; } }; const o = other.slice(); return s.sum() + String(s instanceof L) + o.n + o[0] + o[1] + o.length + Array.isArray(o);`,
  "a species that answers a filled array": `const made = [7, 8, 9]; const a = [1, 2]; a.constructor = { [Symbol.species]: function () { return made; } }; const s = a.slice(); const self = [1, 2, 3]; self.constructor = { [Symbol.species]: function () { return self; } }; const t = self.slice(1); return list(s) + (s === made) + list(t) + (t === self);`,
  "a species with room": `const empty = []; empty.length = 5; const a = [1, 2]; a.constructor = { [Symbol.species]: function () { return empty; } }; return list(a.slice()) + list(empty);`,
  "a species with a huge length": `const a = [1, 2]; a.constructor = { [Symbol.species]: function () { const t = []; t.length = 1e9; return t; } }; const r = a.slice(), c = a.concat([3]); return r.length + "," + r[1] + c.length + "," + c[2];`,
  "a frozen species": `const f = Object.freeze([]); const a = [1, 2]; a.constructor = { [Symbol.species]: function () { return f; } }; let s = ""; for (const g of [() => a.slice(), () => a.concat(3), () => a.slice(2)]) try { s += list(g()); } catch (e) { s += e.constructor.name; } return s;`,
  "array-likes": `const like = { length: 3, 0: "a", 2: "c" }; return list(Array.prototype.slice.call(like)) + list(Array.prototype.slice.call("xyz", 1)) + (function () { return list(Array.prototype.slice.call(arguments, 1)); })(1, 2, 3);`,
  "cut off again and again": `let a = []; for (let i = 0; i < 40; i++) { a.push(i); if (a.length > 7) a = a.slice(3); } return list(a);`,
  splice: `${MIXED} const r = a.splice(1, 3, "x", "y"); const b = [1, , 3, 4]; const q = b.splice(0, 3); return list(a) + list(r) + list(b) + list(q);`,
});

const CONCATS = bodies({
  "arrays and values": `const a = [1, 2], b = ["x"]; return list(a.concat(b, 3, [4, [5]], a, [], a)) + list(a) + list(b) + list([].concat()) + list([].concat(a));`,
  holes: `const a = [1, , 3], e = []; e.length = 2; const b = [1]; b.length = 3; return list(a.concat(a)) + list(e.concat([1])) + list([0].concat(e)) + list(b.concat(b, [2])) + list([].concat(b));`,
  "the array onto itself": `let a = [1, 2]; for (let i = 0; i < 6; i++) a = a.concat(a, i); return list(a);`,
  "many small ones": `let a = []; const parts = []; for (let i = 0; i < 60; i++) parts.push([i, -i]); for (const p of parts) a = a.concat(p); return list(a) + list([].concat(...parts)) + list([].concat.apply([], parts));`,
  "a getter in a later one": `let log = ""; const a = [1, 2], b = [3, 4], c = [5, 6]; Object.defineProperty(b, 0, { get() { log += "g"; c.push(7); a.length = 0; return 0; } }); return list(a.concat(b, c)) + log;`,
  isConcatSpreadable: `const no = [1, 2]; no[Symbol.isConcatSpreadable] = false; const yes = { length: 2, 0: "p", [Symbol.isConcatSpreadable]: true }; const r = [0].concat(no, yes, 5); return r.length + (r[1] === no) + r[2] + (3 in r) + r[4];`,
  "a species that keeps its target": `const kept = [9]; const a = [1, 2]; a.constructor = { [Symbol.species]: function () { return kept; } }; const own = [1, 2]; own.constructor = { [Symbol.species]: function () { return own; } }; return list(a.concat([3])) + list(kept) + list(own.concat([3, 4], own));`,
});

const SPREADS = bodies({
  "every kind of value": `${MIXED} return list([...a]) + list([0, ...a, "end"]) + list([...a, ...a]) + list([...[], ...[], 1]);`,
  "holes become undefined": `const a = [1, , 3], b = [1]; b.length = 3; Array.prototype[2] = "proto"; const s = list([...a]) + list([...b, 4]); delete Array.prototype[2]; return s + list([, ...a, , ...b, ,]);`,
  getters: `let log = ""; const a = [1, 2, 3]; Object.defineProperty(a, 0, { get() { log += "g"; a.push(4); return 0; }, enumerable: true, configurable: true }); return list([5, ...a, 6]) + log;`,
  "an iterator of its own": `const a = [1, 2, 3]; a[Symbol.iterator] = function* () { yield "x"; yield* [7, 8]; }; class R extends Array { *[Symbol.iterator]() { for (let i = this.length; i-- > 0; ) yield this[i]; } } const r = new R(); r.push(1, 2); return list([...a]) + list([0, ...r]) + Math.max(...r);`,
  "a changed next": `const proto = Object.getPrototypeOf([][Symbol.iterator]()), next = proto.next; let n = 0; proto.next = function () { n++; return next.call(this); }; const s = list([...[1, 2]]); proto.next = next; return s + n + list([...[1, 2]]);`,
  "a changed Array.prototype[Symbol.iterator]": `const own = Array.prototype[Symbol.iterator]; Array.prototype[Symbol.iterator] = function* () { yield "changed"; }; const s = [...[1, 2]]; const t = Math.max(...[1, 2]); Array.prototype[Symbol.iterator] = own; return list(s) + t + list([...[1, 2]]);`,
  "a setter behind the end": `let log = ""; Object.defineProperty(Array.prototype, 1, { set(v) { log += "set"; }, configurable: true }); const s = list([...[1, 2, 3]]) + list([1, 2, 3].slice()) + list([1].concat([2, 3])); delete Array.prototype[1]; return s + log;`,
  "arguments of a call": `const f = (...all) => list(all); const a = [3, 1, 2]; return f(...a) + f(0, ...a, ...a, 9) + Math.max(...a) + Math.min(5, ...a) + f(...[]) + list([].concat(...[a, a])) + new Date(...[2020, 1, 1]).getFullYear();`,
  "push of a spread": `const a = [1]; a.push(...a, ...[2, 3]); a.unshift(...a); return list(a);`,
  "arguments objects": `function f() { return list([...arguments]) + list([0, ...arguments]); } return f(1, 2, 3) + f();`,
  "other iterables": `const m = new Map([["a", 1], ["b", 2]]); return list([...new Set([1, 1, 2])]) + list([...m.keys(), ...m.values()]) + list([..."a\\u{1F600}b"]) + list([...new Uint8Array([1, 300])]) + list([...[4, 5].entries()].map(String));`,
  "built-ins that list an iterable": `const a = [3, 1, 2]; return list(Array.from(a)) + list(Array.from(a, (x) => x * 2)) + [...new Set(a)].join() + new Uint8Array(a).join() + new AggregateError(a).errors.join() + list(Array.of(...a)) + String.fromCharCode(...[72, 105]);`,
  "a copy that grows": `let a = []; for (let i = 0; i < 50; i++) a = [...a, i]; for (let i = 0; i < 5; i++) a = ["f" + i, ...a.slice(3)]; const c = [...a]; for (let i = 0; i < 20; i++) c.push(i); return list(a) + list(c);`,
  "large ones": `const a = []; for (let i = 0; i < 3000; i++) a.push(i); const c = [...a, ...a.slice(1000, 2000), ...a.concat(a)]; let s = 0; for (let i = 0; i < c.length; i++) s = (s * 7 + c[i]) % 1000003; return s + "," + c.length;`,
  "a frozen source and what is made of it": `const f = Object.freeze([1, 2]); const c = [...f]; c[0] = 5; c.push(3); delete c[1]; c.length = 6; return list(c) + list(f) + list([...c]) + list(c.slice());`,
});

describeBodies("#10025 slice and splice", SLICES);
describeBodies("#10025 concat", CONCATS);
describeBodies("#10025 spreads", SPREADS);
