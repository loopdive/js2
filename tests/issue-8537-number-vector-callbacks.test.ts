// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #8537: the array methods of a number vector (#8369) whose callback is lowered in place of its calls. */
import { expect, it } from "vitest";
import { describeVectorPrograms, filled, program, runAll } from "./helpers/number-vector-programs.js";

const VECTORS: Record<string, string> = {
  "forEach that adds up": `${filled(20)} let s = 0; a.forEach((x, i) => { s = s + x * i; }); return s;`,
  "a chain of methods": `${filled(30)} return a.filter((x) => x % 2 === 0).map((x) => x + 1).reverse().slice(1, 4).reduce((s, x) => s * 100 + x, 0);`,
  "some and every": `${filled(9)} return (a.some((x) => x > 7) ? 1 : 0) + (a.some((x) => x > 8) ? 10 : 0) + (a.every((x, i) => x === i) ? 100 : 0) + (a.every((x) => x) ? 1000 : 0);`,
  "some and every as values": `${filled(9)} let n = 0; const r = a.length > 99 && a.every((x) => { n++; return true; }); const q = a.some((x) => x > 7); let t = 0; try { throw a.every((x) => x > 7); } catch (e) { t = e === false ? 5 : 6; } return n * 1000 + (r === false ? 100 : 0) + (typeof q === "boolean" ? 10 : 20) + t;`,
  "what find answers": `${filled(9)} const x = a.find((x) => x > 7); const y = a.find((x) => x > 8); return (x === undefined ? 50 : x) + (y === undefined ? 100 : y);`,
  "what find answers as a number": `${filled(9)} return a.find((x) => x > 7) * 2 + (a.find((x) => x > 70) * 2 > 0 ? 1 : 0);`,
  "two missing answers of find": `${filled(4)} return a.find((x) => x > 9) === a.find((x) => x > 8) ? 1 : 0;`,
  "callbacks on an empty array": `${filled(1)} a.pop(); return (a.every((x) => false) ? 1 : 0) + (a.some((x) => true) ? 10 : 0) + a.map((x) => x).length + a.filter((x) => true).length + a.reduce((s, x) => s + x, 42);`,
  "a reduce without an initial value": `${filled(20, "i + 5")} return a.reduce((s, x, i) => s * 3 + x - i);`,
  "a reduce of an empty array without an initial value": `${filled(1)} a.pop(); try { return a.reduce((s, x) => s + x); } catch (e) { return e instanceof TypeError ? 77 : 78; }`,
  "bodies with several returns": `${filled(20)} const m = a.map(function (x, i) { if (x % 2 === 0) return x * 10; const y = x + i; return y; }); return m.reduce((s, x) => s + x, 0);`,
  "a callback that can end without a return": `${filled(20)} const m = a.filter((x) => { if (x < 5) return; if (x > 15) { return 0; } return x & 1; }); return m.length * 100 + m[0];`,
  "a return out of a loop": `${filled(5)} return a.map((x) => { for (let i = 0; i < 10; i++) if (i * i >= x) return i; return -1; }).reduce((s, x) => s * 10 + x, 0);`,
  "a switch and a labelled loop": `${filled(4)} let s = 0; a.forEach((x) => { switch (x) { case 1: s += 10; break; case 2: return; default: s += 1; } outer: for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { if (j === x) continue outer; if (i === 2) return; s++; } }); return s;`,
  "answers of any type, taken for their truth": `${filled(5)} return a.filter((x) => ({})).length + a.filter((x) => null).length * 10 + a.filter((x) => "").length * 100 + a.filter((x) => "a").length * 1000;`,
  "a callback in a callback": `${filled(10)} const b = a.slice(1, 3); let s = 0; a.forEach((x) => b.forEach((y) => { s += x * y; })); return s;`,
  "an array made in a callback": `${filled(5)} let s = 0; a.forEach((x) => { const t = []; for (let i = 0; i < x; i++) t.push(i); s += t.length; }); return s;`,
  "a callback that changes another array": `${filled(5)} const b = a.slice(0, 2); a.forEach((x) => { b[1] = x; }); return b[1] * 10 + b.length;`,
  "a callback that throws": `${filled(5)} let s = 0; try { a.forEach((x) => { if (x === 3) throw new Error("x"); s += x; }); } catch (e) { return s * 10 + 1; } return s;`,
  "NaN and -0": `const a = []; for (let i = 0; i < 5; i++) a.push(i % 2 ? 0 / 0 : -i); const m = a.map((x) => x); let n = 0; for (let i = 0; i < m.length; i++) { const e = m[i]; if (e !== e) n += 1; if (1 / e < 0 && e > -1) n += 10; } return n * 10 + a.filter((x) => x).length;`,
  "outer variables of every kind": `function f(n) { ${filled(20)} let c = 0; var last = -1; let t = ""; a.forEach((x, i) => { c++; last = x * i; n += 0.5; t += "ab"; }); return c * 1000 + last + n + t.length; } return f(5);`,
  "an outer variable that bounds a loop": `${filled(4)} let n = 3; let c = 0; for (let k = 0; k < n; k++) { c++; if (c < 5) a.forEach((x) => { n = n + 1; }); } return c * 100 + n;`,
  "the counter of a loop around the call": `${filled(4)} let n = 0; for (let k = 0; k < 20; k++) { n++; a.forEach((x) => { k += x; }); } return n;`,
  "an outer text that becomes wider": `${filled(4)} let s = "a"; let n = 0; for (let k = 0; k < 3; k++) { n = n * 7 + s.charCodeAt(0) + s.length; a.forEach((x) => { s = "\\u1234\\u5678"; }); } return n;`,
  "names that hide outer ones": `${filled(4)} const y = 5; let x = 6; var t = 7; let s = 0; a.forEach(function (x) { const y = x * 2; var t; s += y + (t === undefined ? 1 : 0); t = x; }); return s * 1000 + x * 100 + y * 10 + t;`,
  "a loop until a callback finds nothing": `${filled(4)} let s = 0; while (a.some((x) => x > s)) s++; return s;`,
  "a variable a closure reads as well": `${filled(5)} let s = 0; const read = () => s; a.forEach((x) => { s += x; }); return read();`,
  "a variable a closure writes as well": `${filled(5)} let s = 0; const add = () => { s += 100; return s; }; a.forEach((x) => { s += x; if (x === 2) s = add() * 2; }); s -= 1; return s;`,
  "a var declared behind the call": `${filled(5)} let s = 0; a.forEach((x) => { if (k === undefined) s += x; }); var k = 7; return s + k;`,
  "a var declared behind the call that a callback writes": `${filled(5)} a.forEach((x) => { k = x; }); const last = k; var k = 7; return last * 10 + k;`,
  "returns through finally": `${filled(5)} let n = 0; const b = a.map((x) => { try { if (x > 3) throw x; return x; } catch (e) { return 50; } finally { n += 100; } }); return b[0] * 10000 + b[4] * 5000 + n;`,
  "a finally around the call": `${filled(5)} let n = 0; try { a.forEach((x) => { try { if (x > 2) return; n += x; } finally { n += 10; } }); } finally { n += 1000; } return n;`,
  "a finally that overrides a return": `${filled(5)} const b = a.map((x) => { try { return x; } finally { return 7; } }); return b[0] * 10 + b[4];`,
  "an exception that leaves the method": `${filled(5)} let n = 0; try { a.forEach((x) => { try { if (x === 3) throw 9; n += x; } finally { n += 10; } }); } catch (e) { n += e * 100; } return n;`,
  "a return out of a for-of loop": `${filled(9)} const y = a.find((x) => { for (const z of "73") { if (z === "" + x) return true; } return false; }); return y === undefined ? 99 : y;`,
  "a callback of a nested function": `function g() { ${filled(4)} let s = 0; a.forEach((x) => { s += x; }); return s; } return g();`,
  "answers of some and every as fields": `${filled(4)} const o = { x: a.some((x) => x === 3), y: a.every((x) => x > 5) }; return (o.x === true ? 1 : 2) * 10 + (o.y === false ? 1 : 2);`,
  "a map to one of two numbers": `${filled(6)} const b = a.map((x) => (x > 2 ? 1 : -1)); return b.reduce((s, x) => s * 2 + x, 0);`,
};

const REALM_ARRAYS: Record<string, string> = {
  "a callback that takes from another array": `${filled(6)} const b = [1, 2]; let s = 0; for (let i = 0; i < a.length; i++) { b.forEach((x) => { a.pop(); }); const y = a[i]; s = s * 10 + (y === undefined ? 7 : y); } return s;`,
  "a callback that moves an index out of the array": `${filled(6)} const b = [1]; let k = 2; b.forEach((x) => { k = 50; }); return a[k] === undefined ? 7 : 8;`,
  "a callback that makes an index a fraction": `${filled(6)} const b = [1]; let k = 2; b.forEach((x) => { k = 1.5; }); a[k] = 5; return a.length * 10 + a.indexOf(5);`,
  "a callback that adds to its array": `${filled(5)} a.forEach((x) => { if (x < 3) a.push(x); }); return a.length;`,
  "a callback that adds through another name": `${filled(5)} const b = a; a.forEach((x) => { if (x < 3) b.push(x); }); return a.length;`,
  "a callback that takes from its array": `${filled(5)} let s = 0; a.forEach((x) => { a.pop(); s += x; }); return s * 10 + a.length;`,
  "a find whose callback takes from its array": `${filled(5)} let n = 0; a.find((x) => { a.pop(); if (x === undefined) n++; return false; }); return n;`,
  "a callback that stores into its array": `${filled(5)} let s = 0; a.forEach((x, i) => { a[4 - i] = 9; s = s * 10 + x; }); return s;`,
  "a callback that takes the array": `${filled(5)} let s = 0; a.forEach((x, i, all) => { s += all.length; }); return s;`,
  "a reduce whose callback takes the array": `${filled(5)} return a.reduce((s, x, i, all) => s + all.length, 0);`,
  "a callback that reads its arguments": `${filled(5)} let s = 0; a.forEach(function (x) { s += arguments.length; }); return s;`,
  "a callback with a receiver": `${filled(5)} let s = 0; a.forEach(function (x) { s += this.k; }, { k: 3 }); return s;`,
  "a callback that writes its parameter": `${filled(5)} let s = 0; a.forEach((x, i) => { x = x * 2 + 1; while (i < 5) { i++; s += x; } }); return s;`,
  "a callback that writes what it adds up": `${filled(5)} return a.reduce((s, x) => { s += x; return s; }, 0);`,
  "a callback whose parameter has a default": `${filled(5)} let s = 0; a.forEach((x, i = 9) => { s += x * i; }); return s;`,
  "a callback with a strictness of its own": `${filled(5)} let s = 0; a.forEach(function (x) { "use strict"; s += x; }); return s;`,
  "a callback that names its receiver": `${filled(5)} let s = 0; a.forEach(function (x) { s += this === 5 ? 1 : 2; }); return s;`,
  "a callback that asks for new": `${filled(5)} let s = 0; a.forEach(function (x) { s += new.target ? 1 : 2; }); return s;`,
  "a callback with a name": `const f = (x) => x * 2; ${filled(5)} return a.map(f)[3];`,
  "a callback that keeps a function": `${filled(5)} const fs = []; a.forEach((x) => { fs.push(() => x); }); return fs[3]();`,
  "a map to text": `${filled(5)} return a.map((x) => "t" + x)[3].length;`,
  "a map that can answer nothing": `${filled(5)} return a.map((x) => { if (x > 2) return x; })[0] === undefined ? 1 : 2;`,
  "a map whose catch answers nothing": `${filled(5)} const b = a.map((x) => { try { if (x > 2) throw 1; return x; } catch (e) {} }); return b[0] * 10 + (b[4] === undefined ? 1 : 2);`,
  "a map to a missing element": `${filled(5)} const b = []; b.push(1); return a.map((x) => b[x])[3] === undefined ? 1 : 2;`,
  "a reduce that starts with a missing element": `${filled(5)} const b = []; b.push(1); return a.reduce((s, x) => s === undefined ? 100 : s + x, b[9]);`,
  "a callback over holes": `const a = []; a[3] = 1; let n = 0; a.forEach((x) => { n++; }); return n;`,
  "methods without the callback they need": `${filled(5)} let n = 0; try { a.forEach(); } catch (e) { n += e instanceof TypeError ? 1 : 10; } try { a.map(); } catch (e) { n += e instanceof TypeError ? 1 : 10; } try { a.reduce(); } catch (e) { n += e instanceof TypeError ? 1 : 10; } return n;`,
  "what forEach answers": `${filled(5)} return a.forEach((x) => {}) === undefined ? 1 : 2;`,
};

describeVectorPrograms("#8537 number vector callbacks", VECTORS, REALM_ARRAYS);

// JavaScript throws here. Such a read is a closure's: once a closure can do it, these programs keep the realm array.
it.each(["standalone", "linear"] as const)(
  "leaves a let declared behind the call to a closure on %s",
  async (target) => {
    const source = program(`${filled(5)} let s = 0; a.forEach((x) => { s += x + k; }); let k = 7; return s + k;`);
    await expect(runAll(source, ["run"], target)).rejects.toThrow(
      `run__closure_0 reads "k", a local of its enclosing function declared after`,
    );
  },
);
