// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #8369: an empty array literal that provably only holds numbers and never leaves its function is a vector of
 * unboxed numbers on the Prepared standalone path. Each program runs against the same source in the JS engine; the
 * second table checks which programs keep the realm array, whose behaviour the vector could not reproduce.
 */
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { compile } from "../src/index.js";
import { yieldToRpc } from "./helpers/prepared-compile-after-rpc.js";
import { runPreparedScript, TEST262_SCRIPT } from "./helpers/prepared-script-run.js";

async function build(source: string) {
  await yieldToRpc();
  const result = await compilePreparedBenchmark(typedEntryProgram(source, [{ name: "run", arity: 0 }]), {
    target: "standalone",
  });
  if (!result.ok) throw new Error(result.error);
  const module = new WebAssembly.Module(result.binary as BufferSource);
  const exports = new WebAssembly.Instance(module, {}).exports as Record<string, () => number>;
  exports.__module_init?.();
  // The realm's array methods are only in a module that allocates a realm array.
  return { value: exports.run!(), vector: !Buffer.from(result.binary).includes("Array.prototype.push") };
}

/** The JS engine's answer, in a fresh realm: some programs change a prototype. */
async function expected(source: string): Promise<number> {
  const { createContext, runInContext } = await import("node:vm");
  return Number(runInContext(`${source.replace("export function", "function")}\nrun()`, createContext({})));
}

const VECTORS: Record<string, string> = {
  "an element computed with, in a local without a type of its own": `const a = []; a.push(1); for (let i = 0; i < 3; i++) { const s = a[i] + 1; a.push(s | 0); } return a[3] + 0;`,
  "two elements added in such a local": `const a = []; a.push(1); a.push(1); for (let i = 2; i < 10; i++) { const x = a[i - 1] + a[i - 2]; a.push(x % 1000); } return a[9] + 0;`,
  "fill and sum": `const a = []; for (let i = 0; i < 100; i++) a.push(i * 2); let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return s;`,
  "a store that reads the vector itself": `const a = []; a.push(1); for (let i = 1; i < 20; i++) a.push(0); for (let i = 1; i < 20; i++) a[i] = a[i - 1] + i; return a[19] + 0;`,
  "a store past the end leaves missing elements": `const a = []; a.push(1); a[5] = 7; let n = 0; for (let i = 0; i < a.length; i++) if (a[i]) n++; return n * 100 + a.length;`,
  "a missing element is NaN in arithmetic": `const a = []; a.push(1); a[3] = 2; const x = a[1] + 1; return x === x ? 1 : 2;`,
  "a read out of range is NaN in arithmetic": `const a = []; a.push(1); const x = a[9] * 2; const y = a[-1] * 2; return (x === x ? 1 : 0) + (y === y ? 2 : 0);`,
  "growth past the initial capacity": `const a = []; for (let i = 0; i < 5000; i++) a.push(i % 7); let s = 0; for (let i = 0; i < 5000; i++) s += a[i] * i; return s;`,
  "a store at every index a loop counts to": `const N = 9; const a = []; for (let i = 0; i < N * N; i++) a.push(0); for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) a[i * N + j] = i - j; let s = 0; for (let i = 0; i < a.length; i++) s = s * 3 % 1009 + a[i]; return s;`,
  "a store at a counter that starts and steps by another": `const N = 50; const a = []; for (let i = 0; i < N; i++) a.push(1); for (let i = 2; i * i < N; i++) for (let j = i * i; j < N; j += i) a[j] = 0; let n = 0; for (let i = 2; i < N; i++) if (a[i] === 1) n++; return n;`,
  "a store at every index the vector has": `const a = []; for (let i = 0; i < 9; i++) a.push(i); for (let i = 0; i < a.length; i++) a[i] = a[i] * a[i]; return a[8] + a[2];`,
  "compound stores": `const a = []; a.push(1); a.push(2); a[0] += 5; a[1] *= 7; a[0]++; --a[1]; a[4] += 1; const m = a[4] + 0; return a[0] * 100 + a[1] + (m === m ? 0.5 : 0);`,
  "sums of two of its elements": `const a = []; a.push(1); a.push(1); for (let i = 2; i < 30; i++) a.push(a[i - 1] + a[i - 2]); return a[29] + 0;`,
  "a running sum of the vector stored back": `const a = []; for (let i = 0; i < 10; i++) a.push(i); let s = 0; for (let i = 0; i < 10; i++) { s += a[i]; a[i] = s; } return a[9] + a[3];`,
  "two vectors that read each other": `const a = []; const b = []; for (let i = 0; i < 5; i++) { a.push(i); b.push(9 - i); } let s = 0; for (let i = 0; i < 5; i++) s += a[i] * b[4 - i]; return s;`,
  "a var": `var a = []; for (var i = 0; i < 5; i++) a.push(i); var s = 0; for (var j = 0; j < a.length; j++) s += a[j]; return s;`,
  "a second name": `const a = []; const b = a; a.push(1); b.push(2); return a[1] * 10 + b.length;`,
  "an element that surely exists, returned": `const a = []; for (let i = 0; i < 9; i++) a.push(i * i); return a[8];`,
  "an element that surely exists, copied": `const a = []; for (let i = 0; i < 9; i++) a.push(i * i); let m = a[0]; for (let i = 0; i < a.length; i++) { const x = a[i]; if (x > m) m = x; } return m;`,
  "one of two elements that surely exist": `const a = []; a.push(1); { a.push(3); } const m = a[0] > a[1] ? a[0] : a[1]; return m;`,
  "elements a loop pushes at every second count": `const a = []; for (let i = 0; i < 5; i += 2) a.push(i); const x = a[2]; return x;`,
  "a store that appends": `const a = []; a.push(4); a[1] = 5; const x = a[0]; return x + a.length;`,
  "-0 and NaN survive": `const a = []; a.push(-0); a.push(NaN); return (1 / a[0] < 0 ? 1 : 0) + (a[1] === 1 ? 2 : 0);`,
  "a number of the vector whose local later holds a string": `const a = []; a.push(1); let n = a.length; if (n < 10) n = "0" + n; return n === "01" ? 1 : 2;`,
  "a sum with an element whose local later holds null": `const a = []; a.push(1); let n = a[0] + 1; n = null; return n === null ? 1 : 2;`,
  "a local that later holds a string, set by a closure": `const a = []; a.push(3); let m = a.length; const f = () => { m = "k"; }; f(); return m === "k" ? 1 : 2;`,
  "a missing element stored back into a vector": `const a = []; const b = []; a.push(1); b.push(2); b[0] = a[9]; const x = b[0] + 0; return x === x ? 1 : 2;`,
  "an empty array the next loop fills": `const N = 9; const a = []; for (let i = 0; i < N; i++) a[i] = i * 2; a.push(5); return a[8] * 100 + a.length;`,
  "a filled array that grows past its fill": `var a = []; for (var i = 0; i < 9; i++) a[i] = i * 2; a.push(5); a[12] = 3; return a[8] + a.length + a[9];`,
  "fills of a length each iteration decides": `let r = 0; for (let k = 0; k < 5; k++) { const n = k - 2; const a = []; for (let i = 0; i < n; i++) a[i] = 7; a.push(1); r = r * 10 + a.length; } return r;`,
  "a fill whose length a later loop reads": `let r = 0; for (let k = 0; k < 6; k++) { if (k > 4) break; const n = k * k; const a = []; for (let i = 0; i < n; i++) a[i] = i; r = r * 100 % 9973 + a.length; } return r;`,
  "a name declared after a filled array reads it empty": `const a = [], m = a.length; for (let i = 0; i < 5; i++) a[i] = i; return m * 100 + a.length;`,
  "a push between the literal and its fill": `const a = [], p = a.push(9); for (let i = 0; i < 2; i++) a[i] = i; return p * 10 + a.length;`,
  "a filled array declared before its bound": `const a = [], n = 5; for (let i = 0; i < n; i++) a[i] = i; return a.length;`,
  "a filled array declared after its bound": `const n = 5, a = []; for (let i = 0; i < n; i++) a[i] = i; return a.length;`,
  "a length whose local later takes a for-of value": `const a = []; a.push(1); let n = a.length; for (const v of [7, 8]) if (v > n) n = v; return n;`,
  "a length a for-of value is added to": `const a = []; a.push(1); let n = a.length; for (const v of [7, 8]) n += v; return n;`,
  "a length a for-of value is subtracted from": `const a = []; a.push(1); let n = a.length; for (const v of [7, 8]) n -= v; return n;`,
  "a length whose local later takes itself or a string": `const a = []; a.push(1); let n = a.length; n = n || "none"; return n;`,
  "a length whose local later takes itself or null": `const a = []; a.push(1); let n = a.length; n = n < 1 ? null : n; return n;`,
  "a length whose local later takes a property": `const a = []; a.push(1); const s = new Set([1, 2]); const o = { k: 3 }; let n = a.length; let m = a.length; n = s.size; m = o["k"]; return n * 10 + m;`,
  "a length null is added to": `const a = []; a.push(1); let n = a.length; n += null; return n;`,
  "a sum of a length whose local later takes another value": `const a = []; a.push(1); const n = a.length; let m = n + 1; for (const v of [7, 8]) m = v; return m;`,
  "a length stored second into a local that takes other values": `const a = []; a.push(1); let n = 0; n = a.length; for (const v of [7, 8]) n = v; return n;`,
  "elements that locals pass around": `const a = []; a.push(3); let x = a[0]; let y = 1; for (let i = 0; i < 5; i++) { const t = x + y; x = y; y = t; } return x * 100 + y;`,
  "a push's result in a local that takes other values": `const a = []; let n = a.push(5); for (const v of [7, 8]) n = v; return n;`,
  "a push's result behind a comma": `const a = []; let n = (a.push(1), a.push(5)); for (const v of [7, 8]) n = v; return n;`,
  "a length an object passes on": `const a = []; a.push(5); const o = { k: a.length }; let n = o.k; n = n || "none"; return n;`,
  "a length destructured out of an array": `const a = []; a.push(5); let [n] = [a.length]; for (const v of [7, 8]) n = v; return n;`,
  "a length or an object by a condition": `const a = []; a.push(5); const p = [1][0]; const x = p ? { q: 3 } : a.length; return x.q;`,
  "a length behind a constant condition": `const a = []; a.push(5); const n = true || a.length; const m = false || a.length; return n === true ? m : 2;`,
  "a length or a string by a condition": `const a = []; a.push(5); const n = a.length; const s = n > 9 ? "many" : n; return s;`,
  "a length with a leading zero or without": `const a = []; a.push(5); const n = a.length; const s = n < 10 ? "0" + n : n; return s === "01" ? 1 : 2;`,
  "a sum of elements or a string, as a string": `const a = []; a.push(5); a.push(6); let sum = 0; for (let i = 0; i < a.length; i++) sum += a[i]; return String(sum > 30 ? "hi" : sum) === "11" ? 1 : 2;`,
  "a length or false, or a string": `const a = []; a.push(5); const n = a.length; const s = n > 3 ? "many" : n > 0 ? n : false; return s;`,
  "a string of a length, or true": `const a = []; a.push(5); const n = a.length; const s = n < 10 ? "0" + n : true; return s === "01" ? 1 : 2;`,
  "elements as the tests of loops": `const a = []; a.push(2); a.push(1); a.push(0); let i = 0; do { i++; } while (a[i]); let k = 0; for (; a[k]; ) k++; return i * 10 + k;`,
  "a long sum of elements": `const a = []; a.push(5); return ${Array(200).fill("a[0]").join(" + ")};`,
  "a property of a length": `const a = []; a.push(5); const n = a.length; return n.length === undefined ? 1 : 2;`,
  "a length thrown and caught": `const a = []; a.push(5); try { throw a.length; } catch (e) { return e; }`,
  "arguments of Math functions": `const a = []; a.push(5); a.push(2); const x = a[0], y = a[1]; return Math.max(x, y) * 10 + Math.sqrt(x - 1);`,
  "two arrays of one name in sibling blocks": `const b = []; const c = []; b.push(5); { const x = b; x.length; } { const x = c; x.push(1); x.push(2); } return b[1] * 1 === 1 ? 1 : b.length * 10 + c.length;`,
  "a counter that steps by a fraction": `const a = []; for (let i = 1; i < 5; i++) a.push(i); let s = 0; for (let i = 0; i < 4; i += 0.5) { const y = a[i] * 2; if (y !== y) s++; } return s;`,
  "a stored value that makes the array larger": `const a = []; for (let i = 0; i < 4; i++) a.push(i); const c = a.length; a[0] = c > 2 ? a.push(5) : 0; return a[0] * 10 + a.length;`,
  "an added value that makes the array larger": `const a = []; for (let i = 0; i < 4; i++) a.push(i); const c = a.length; a[1] += c > 2 ? a.push(5) : 0; return a[1] * 10 + a.length;`,
  "stored values that make the array larger, in a loop": `const a = []; for (let i = 0; i < 4; i++) a.push(i); const c = a.length; for (let i = 0; i < 4; i++) a[i] = i % 2 ? a.push(i) : 1 + (i > 1 ? a.push(9) : 3); let s = 0; for (let i = 0; i < a.length; i++) s = s * 11 + a[i]; return s;`,
  "an element read by an index that makes the array larger": `const a = []; for (let i = 0; i < 4; i++) a.push(i); const c = a.length; return a[c > 2 ? a.push(5) - 1 : 0] * 10 + a.length;`,
};

/** Programs whose functions return a number of a vector, and elsewhere another value; then what `run` does with it. */
const RESULTS: Record<string, readonly [functions: string, body: string]> = {
  "a length or a string": [
    `function f(p) { const a = []; a.push(5); if (p) return a.length; else return "z"; }`,
    `return String(f(0)) + f(1) === "z1" ? 1 : 2;`,
  ],
  "a length or nothing": [
    `function f(p) { const a = []; a.push(5); if (p) return; return a.length; }`,
    `return f(1) === undefined ? f(0) : 2;`,
  ],
  "a length or false": [
    `function f(p) { const a = []; a.push(5); if (p) return false; return a.length; }`,
    `return f(1) === false ? f(0) : 2;`,
  ],
  "a comparison and a length": [
    `function f() { const a = []; a.push(5); return a.length > 9 && a.length; }`,
    `return f() === false ? 1 : 2;`,
  ],
  "a local that holds a length or a string": [
    `function f() { const a = []; a.push(5); const x = a.length || "none"; return x; }`,
    `return f();`,
  ],
  "the result of another such function or a string": [
    `function f() { const a = []; a.push(5); return a.length; } function g(p) { if (p) return f(); return "q"; }`,
    `return g(1) + (g(0) === "q" ? 10 : 0);`,
  ],
  "a length, for a local that takes other values": [
    `function f() { const a = []; a.push(5); return a.length; }`,
    `let n = f(); for (const v of [7, 8]) n = v; return n;`,
  ],
  "a length or an object": [
    `function f(p) { const a = []; a.push(5); return p ? a.length : { q: 3 }; }`,
    `return f(1) + f(0).q;`,
  ],
  "a length, for a typed global": [
    `function f() { const a = []; a.push(5); return a.length; } const N = f();`,
    `return N * 3;`,
  ],
  "an element and a length in an object": [
    `function f() { const a = []; a.push(5); a.push(6); const low = a[0]; return { low, count: a.length }; }`,
    `const { low, count } = f(); return low * 10 + count;`,
  ],
  "a sum two arrays and a global give each other": [
    `var total = 0; function add() { const b = []; b.push(total); total = b[0] + 1; return total; }`,
    `const a = []; for (let i = 0; i < 4; i++) a.push(add()); return a[3] * 10 + total;`,
  ],
};

const REALM_ARRAYS: Record<string, string> = {
  "a negative index names a property": `const a = []; a.push(1); a[-1] = 5; return a[-1] + a.length;`,
  "a fractional index names a property": `const a = []; a.push(1); const k = 1 / 2; a[k] = 5; return a[k] + a.length;`,
  "an element compared with undefined": `const a = []; a.push(1); a[3] = 1; return a[1] === undefined ? 1 : 2;`,
  "an element copied into a local": `const a = []; a.push(1); const x = a[4]; return typeof x === "undefined" ? 1 : 2;`,
  "two missing elements are equal": `const a = []; a.push(1); a[5] = 1; return a[2] === a[3] ? 1 : 2;`,
  "a replaced push": `Array.prototype.push = function (v) { this[this.length] = v + 1; }; const a = []; a.push(1); return a[0] + 0;`,
  "an inherited element": `Array.prototype[1] = 9; const a = []; a.push(1); a[2] = 3; return a[1] + 0;`,
  "an inherited element of Object.prototype": `const p = Object.getPrototypeOf({}); p[1] = 9; const a = []; a.push(1); return a[1] + 0;`,
  "a prototype reached by a computed key": `const k = ["proto", "type"].join(""); [].constructor[k][1] = 9; const a = []; a.push(1); return a[1] + 0;`,
  "a vector that leaves the function": `const a = []; a.push(3); const f = (x) => x.length; return f(a);`,
  "a vector a closure captures": `const a = []; a.push(3); const f = () => a.push(4); f(); return a.length;`,
  "an element read in an optional chain": `const a = []; a.push(5); const x = a?.[0]; return x + 1;`,
  "a length read in an optional chain": `const a = []; a.push(5); a.push(7); let s = 0; for (let i = 0; i < a?.length; i++) s += a[i]; return s;`,
  "a push in an optional chain": `const a = []; a?.push(5); return a[0] + a.length;`,
  "an optional push": `const a = []; a.push?.(5); return a[0] + 1;`,
  "an element that starts an optional chain": `const a = []; a.push(5); return a[0]?.toFixed(1) === "5.0" ? 1 : 2;`,
  "an element that a pattern stores into, with a default": `const a = []; a.push(1); [a[0] = 5] = [7]; return a[0] * 2;`,
  "an element that a for-of head stores into, with a default": `const a = []; a.push(1); let s = 0; for ({ x: a[0] = 5 } of [{ x: 2 }, {}]) s += a[0]; return s;`,
  "a string stored late": `const a = []; a.push(1); a.push("2"); return a[0] + a[1] === "12" ? 1 : 2;`,
  "a value whose type depends on itself": `const a = []; a.push(1); a.push(1); for (let i = 2; i < 30; i++) { const next = a[i - 1] + a[i - 2]; a.push(next); } return a[29] + 0;`,
  "two vectors, one of which holds a string": `const a = []; const b = []; a.push(1); b.push(2); b.push("3"); return a[0] + b[1] === "13" ? a[0] * b[0] : 0;`,
  "a store at an index with no known bound": `const f = (n) => { const a = []; a.push(1); a[n] = 5; return a[n] + a.length; }; return f(-1) + f(0.5) + f(3);`,
  "a store after the loop that counted the index": `const a = []; a.push(1); for (var i = 0; i < 3; i++) a.push(i); i = -1; a[i] = 5; return a[i] + a.length;`,
  "a store at a counter another function changes": `const a = []; a.push(1); const f = () => { i = -1; }; for (var i = 0; i < 3; i++) { if (i === 2) { f(); a[i] = 5; i = 9; } } return a[-1] === undefined ? 1 : 2;`,
  "a store far past the end": `const a = []; a.push(1); a[100000000] = 5; return a.length;`,
  "a store at a fractional counter": `const a = []; a.push(1); a.push(2); for (let i = 0.5; i < a.length; i++) a[i] = 9; return a[0] * 10 + a[1];`,
  "a value computed from a dynamic value through a local": `const v = ["1"][0]; const a = []; a.push(1); let s = 0; for (let i = 0; i < 2; i++) { s += a[0]; a.push(s); s = v; } return a[2] === "11" ? 1 : 2;`,
  "a prototype reached by a computed constructor": `const k = ["con", "structor"].join(""); [][k].prototype[1] = 9; const a = []; a.push(1); return a[1] + 0;`,
  "a parameter of unknown type": `const g = (v) => { const a = []; a.push(v); return a[0] + 1; }; return g("x") === "x1" ? 1 : 2;`,
  "elements iterated with for-of": `const a = []; a.push(1); a[2] = 3; let n = 0; for (const x of a) if (x === undefined) n++; return n;`,
  "a vector concatenated with a string": `const a = []; a.push(1); a.push(2); return a + "" === "1,2" ? 1 : 2;`,
  "a name that takes one of two vectors": `const a = []; const b = []; a.push(1); b.push(2); let c = a; c.push(5); c = b; c.push(6); return a[1] * 10 + b[1] + c.length;`,
  "a conditional that yields one of two vectors": `const a = []; const b = []; a.push(1); b.push(2); const c = a.length > 1 ? a : b; c.push(6); return a.length * 10 + b.length;`,
  "a var declared twice": `var a = []; a.push(1); a.push(2); var a = []; a.push(3); var s = 0; s += a[0]; var s = "x"; return a.length + s.length;`,
  "a var read before it is stored": `let r = 0; for (let i = 0; i < 2; i++) { if (i === 1) r = a.length; var a = []; a.push(1); a.push(2); } return r;`,
  "a name without a first value": `let a; let r = 0; try { r = a.length; } catch (e) { r = 7; } a = []; a.push(1); return r + a.length;`,
  "a copied element of an array with a gap": `const a = []; a.push(1); a[3] = 2; const x = a[0]; const y = a[1]; return y === undefined ? x : 2;`,
  "a copied element a loop with break may not push": `const a = []; for (let i = 0; i < 5; i++) { if (i === 2) break; a.push(i); } const x = a[4]; return x === undefined ? 1 : 2;`,
  "a copied element a loop with continue may not push": `const a = []; for (let i = 0; i < 5; i++) { if (i === 2) continue; a.push(i); } const x = a[4]; return x === undefined ? 1 : 2;`,
  "a copied element one past the last push": `const a = []; for (let i = 0; i < 5; i += 2) a.push(i); const x = a[3]; return x === undefined ? 1 : 2;`,
  "a copied element a conditional pushes": `const a = []; if (Math.max(0, 1) === 0) a.push(1); const x = a[0]; return x === undefined ? 1 : 2;`,
  "a copied element a loop without iterations pushes": `const a = []; for (let i = 5; i < 5; i++) a.push(i); const x = a[0]; return x === undefined ? 1 : 2;`,
  "a copied element that is a missing element of another": `const a = []; const b = []; a.push(b[0]); const x = a[0]; return x === undefined ? 1 : 2;`,
  "a copied element read before the push": `const a = []; let n = 0; for (let i = 0; i < 2; i++) { const x = a[0]; if (x === undefined) n++; a.push(1); } return n;`,
  "a copied element at a counter a pattern changes": `const a = []; a.push(1); for (let i = 0; i < a.length; i++) { [i] = [7]; const x = a[i]; return x === undefined ? 1 : 2; } return 3;`,
  "a copy that later holds a string": `const a = []; a.push(4); let x = a[0]; x = "s"; return x === "s" ? 1 : 2;`,
  "a written length": `const a = []; a.push(1); a.push(2); a.length = 1; return a.length;`,
  "a missing element that is also the value of its store": `const b = []; b.push(1); let y = 3; y = b[0] = b[9]; return y === undefined ? 1 : 2;`,
  "a missing element returned by its store": `const f = () => { const b = []; b.push(1); return b[0] = b[9]; }; return f() === undefined ? 1 : 2;`,
  "a missing element passed on through two stores": `const a = []; const b = []; const c = []; a.push(1); b.push(1); c.push(1); c[0] = b[0] = a[9]; const x = c[0]; return x === undefined ? 1 : 2;`,
  "a missing element compared with the value of a store": `const a = []; const b = []; a.push(1); a[3] = 2; b.push(1); return a[1] === (b[0] = b[9]) ? 1 : 2;`,
  "a counter another declarator of the header changes": `const a = []; a.push(1); for (let i = 0, j = (i = -1); i < a.length; i++) a[i] = 5; return a.length * 10 + a[0];`,
  "a counter another declarator of a counted header changes": `const a = []; for (let i = 0, j = i++; i < 2; i++) a.push(5); const x = a[1]; return x === undefined ? 1 : 2;`,
  "a counter that another loop declares again": `var a = []; a.push(0); for (var i = 0; i < 3; i++) a[i] = 1; for (var i = 0; i < 3; i++) {} return a.length;`,
  "a counter that later holds another type": `const a = []; a.push(1); for (var i = 0; i < 3; i++) a[i] = 5; i = "x"; return a.length;`,
  "a value a pattern assigns": `const a = []; let x = 0, y = 1; for (let i = 0; i < 10; i++) { a.push(x); [x, y] = [y, x + y]; } let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return s;`,
  "a string key that names the length": `const a = []; a.push(1); let s = 0; for (let i = 0; i < a["length"]; i++) s += a[i]; return s;`,
  "a string key that names an element": `const a = []; a.push(4); return a["0"] + 0;`,
  "a name a for-of head declares again": `const a = []; a.push(1); { const x = a; x.length; } const v = a[0]; for (const x of [[7]]) x[0] = 2; return v;`,
  "a name declared again without a value": `const a = []; a.push(1); { const x = a; x.length; } const v = a[0]; { let x; x = [3]; x[0] = 2; } return v;`,
  "a name a catch declares again": `const a = []; a.push(1); { const x = a; x.length; } const v = a[0]; try { a.push(4); } catch (x) { x[0] = 2; } return v;`,
  "names that are initialized by each other": `const c = []; c.push(1); const v = c[0]; const q = c; { var p = r; var r = p; r = q; r[0] = 4; } return v + c[0];`,
  "a store that leaves a gap of millions": `const a = []; a.push(1); a[16000000] = 1; return a.length;`,
  "a missing element, where another array of the name has one": `const b = []; const c = []; b.push(5); { const x = b; x.length; } { const x = c; x.push(1); x.push(2); } return b[1] === undefined ? 1 : 2;`,
};

const program = (body: string) => `export function run() { ${body} }\n`;

/** A function in the body of a `var` loop runs after it, when the counter holds a value the loop never gave it. */
const DEFERRED_READS: Record<string, string> = {
  "a remainder by the exit value": `let g; for (var i = 1; i < 3; i++) { g = () => 5 % i; } i = 0; return g();`,
  "a remainder of a later store": `let g; for (var i = 0; i < 3; i++) { g = () => i % 2; } i = 2.5; return g();`,
  "a length the counter no longer bounds": `let g; for (var i = 0; i < 3; i++) { g = () => { const a = []; a.push(1); a.push(2); let r = 2; for (let j = 0; j < i; j++) { const x = a[j]; if (x === undefined) r = 1; } return r; }; } return g();`,
};

describe("#8369 number vectors", () => {
  it.each(Object.entries(DEFERRED_READS))("reads a var counter late: %s", async (_, body) => {
    expect((await build(program(body))).value).toBe(await expected(program(body)));
  });

  it("follows a value through a long chain of functions", async () => {
    const chain = Array.from({ length: 420 }, (_, n) => {
      const next = n < 419 ? `f${n + 1}(p)` : "1";
      return `function f${n}(p) { let x = 1; x = x + ${next}; return x; }`;
    });
    expect((await build(`${chain.join("\n")}\n${program("return f0(1);")}`)).value).toBe(421);
  });

  it("keeps the realm arrays of a cycle that a string enters elsewhere", async () => {
    const functions = `var total = 0; function add() { const b = []; b.push(total); total = b[0] + 1; return total; }
      function spoil() { total = "z"; }`;
    const body = `const a = []; a.push(add()); spoil(); const x = a[0]; return add() === "z1" ? x : 0;`;
    expect(await build(`${functions}\n${program(body)}`)).toEqual({ value: 1, vector: false });
  });

  it("reads an array empty before the loop that fills it, on the ordinary pipeline", async () => {
    const body = `const a: number[] = [], m = a.length; for (let i = 0; i < 5; i++) a[i] = i; return m * 100 + a.length;`;
    const result = await compile(`export function run(): number { ${body} }`, { target: "standalone" });
    expect(result.success).toBe(true);
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(result.binary as BufferSource), {});
    expect((exports.run as () => number)()).toBe(5);
  });

  it("keeps the arrays of a generator out of its frame's way", async () => {
    const script = `
      function* over() { var a = []; a.push(4); yield a[0] * 2; }
      function* counted() { const a = []; a.push(4); yield 1; return a.length; }
      class C { *m() { const a = []; for (let i = 0; i < 3; i++) a.push(i); yield a.length; yield a[2] * 5; } }
      const steps = counted(), method = new C().m();
      steps.next(); method.next();
      if (over().next().value !== 8 || steps.next().value !== 1 || method.next().value !== 10) throw 1;`;
    expect(await runPreparedScript(script, "test.js", TEST262_SCRIPT)).toBe("returned");
  });

  it("takes a class member's parameter for the dynamic value, whatever its default is", async () => {
    const script = `
      class C {
        constructor(x = 1) { const a = []; a.push(x); this.first = a[0]; }
        same(x = 1) { const a = []; a.push(7); return a[3] == x; }
        kept(x = 1) { const a = []; a.push(x); let t = 0; t += x; return typeof a[0] + t; }
        static differs(x = 1) { const a = []; a.push(7); return x != a[3]; }
      }
      const c = new C("s");
      if (c.first !== "s" || !c.same(null) || c.same() || C.differs(null) || !C.differs()) throw 1;
      if (c.kept() !== "number1" || c.kept("k") !== "string0k") throw 2;`;
    expect(await runPreparedScript(script, "test.js", TEST262_SCRIPT)).toBe("returned");
  });

  it("keeps the arrays of an async function out of its frame's way", async () => {
    const script = `
      let r = 0;
      const f = async () => { const a = []; a.push(1); r = a[0] + 1; };
      const g = async () => { const a = []; a.push(3); r = a[0] + a.length; await null; a.push(r); };
      f(); if (r !== 2) throw 1;
      g(); if (r !== 4) throw 2;`;
    expect(await runPreparedScript(script, "test.js", TEST262_SCRIPT)).toBe("returned");
  });

  it.each(Object.entries(VECTORS))("lays out %s as a vector", async (_, body) => {
    const { value, vector } = await build(program(body));
    expect(value).toBe(await expected(program(body)));
    expect(vector).toBe(true);
  });

  it.each(Object.entries(RESULTS))("returns %s", async (_, [functions, body]) => {
    const source = `${functions}\n${program(body)}`;
    const { value, vector } = await build(source);
    expect(value).toBe(await expected(source));
    expect(vector).toBe(true);
  });

  it.each(Object.entries(REALM_ARRAYS))("keeps the realm array for %s", async (_, body) => {
    const { value, vector } = await build(program(body));
    expect(value).toBe(await expected(program(body)));
    expect(vector).toBe(false);
  });
});
