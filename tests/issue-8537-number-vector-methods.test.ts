// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #8537: the array methods of a number vector (#8369) that take no callback, on both backends of the Prepared path.
 */
import { describeVectorPrograms, filled } from "./helpers/number-vector-programs.js";

const VECTORS: Record<string, string> = {
  "pop until the array is empty": `${filled(100)} let n = 0; while (a.length > 0) { a.pop(); n = n + 1; } return n;`,
  "what pop answers, added up": `${filled(10)} let s = 0; while (a.length > 0) { s += a.pop() * 2; } return s;`,
  "pop of an empty array": `${filled(1)} a.pop(); const x = a.pop(); return x === undefined ? 7 : 8;`,
  "pop of an empty array as a number": `${filled(1)} a.pop(); return a.pop() * 2;`,
  "the type of what pop answers": `${filled(3)} const x = a.pop(); return typeof x === "number" ? x : -1;`,
  "a push after a pop": `${filled(3)} a.pop(); a.push(9); return a[2] * 100 + a.length;`,
  "slices of a constant range": `${filled(100)} let n = 0; for (let i = 0; i < 10; i++) { const p = a.slice(10, 50); n = n + p.length; } return n;`,
  "a slice from the end": `${filled(10)} const p = a.slice(-3); return p.length * 100 + p[0] * 10 + p[2];`,
  "a slice is an array of its own": `${filled(10)} const p = a.slice(); p.push(5); p[0] = 77; return a.length * 1000 + p.length * 100 + a[0] + p[0];`,
  "slices out of order, out of range, and of NaN": `${filled(5)} return a.slice(3, 1).length + a.slice(-100, 100).length * 10 + a.slice(1, -1).length * 100 + a.slice(NaN, 2.9).length * 1000;`,
  "a slice with holes": `const a = []; a[3] = 5; const p = a.slice(1); return p.indexOf(5) * 10 + p.length;`,
  "reverse answers the same array": `${filled(7)} a.reverse(); const b = a.reverse(); b.reverse(); return a[0] * 100 + b[6] * 10 + a.length;`,
  "methods of what a method answers": `${filled(4)} return a.reverse()[0] + a.reverse().length * 10 + a.slice(1).reverse()[0] * 100;`,
  "fill of a range": `${filled(6)} a.fill(3, 1, 4); let s = 0; for (let i = 0; i < a.length; i++) s = s * 10 + a[i]; return s;`,
  "fill of all elements": `${filled(6)} const b = a.fill(-0); return 1 / b[5];`,
  includes: `${filled(10)} const has = a.includes(3); return (has ? 1 : 0) + (a.includes(50) ? 10 : 0);`,
  "searches for NaN and -0": `const a = []; a.push(0 / 0); a.push(-0); return (a.includes(NaN) ? 1 : 0) + (a.includes(0) ? 10 : 0) + a.indexOf(NaN) * 100 + a.indexOf(0) * 1000;`,
  "indexOf from an index": `${filled(10, "i % 4")} return a.indexOf(1, 2) + 10 * a.indexOf(1, -3) + 100 * a.indexOf(1, 20);`,
  "lastIndexOf from an index": `${filled(10, "i % 4")} return a.lastIndexOf(1) + 10 * a.lastIndexOf(1, -3) + 100 * a.lastIndexOf(1, 4) + 1000 * a.lastIndexOf(NaN) + a.lastIndexOf(3, NaN);`,
  "an argument that changes the array": `${filled(2)} return a.indexOf(5, a.push(5) - 1);`,
  "a loop that counts by an assignment": `const a = []; for (let i = 0; i < 9; i = i + 1) a.push(i); a.push(9); const b = []; for (let i = 0; i < 9; i = i + 2) b.push(i); return a.length * 100 + a[9] * 10 + b.length;`,
  "methods of an empty array": `const a = []; a.push(1); a.pop(); return a.indexOf(1) + a.slice().length + a.reverse().length + a.fill(2).length + (a.includes(1) ? 1 : 0);`,
  "arguments that change the length": `${filled(4)} const b = a.slice(-2, a.push(9)); a.fill(7, -1, a.push(8)); return b.length * 1000 + b[0] * 100 + a[4] * 10 + a[5];`,
  "a stored value that makes the array larger": `${filled(4)} const c = a.length; a[0] = c > 2 ? a.push(5) : 0; return a[0] * 10 + a.length;`,
  "an added value that makes the array larger": `${filled(4)} const c = a.length; a[1] += c > 2 ? a.push(5) : 0; return a[1] * 10 + a.length;`,
  "a stored value behind a push that a condition hides": `${filled(4)} const c = a.length; a[0] = c > 2 && a.push(5) > 4 ? 7 : 8; return a[0] * 10 + a.length;`,
  "stored values that make the array larger, in a loop": `${filled(4)} for (let i = 0; i < 4; i++) a[i] = i % 2 ? a.push(i) : 1 + (i > 1 ? a.push(9) : 3); let s = 0; for (let i = 0; i < a.length; i++) s = s * 11 + a[i]; return s;`,
  "one of two numbers": `const a = []; for (let i = 0; i < 6; i++) { const k = i % 2 ? 1 : 0; a.push(k); a.push(i > 2 ? 7 : 5); } a[0] = a[1] === 5 ? 2 : 3; let s = 0; for (let i = 0; i < a.length; i++) s = s * 3 + a[i]; return s;`,
};

const REALM_ARRAYS: Record<string, string> = {
  "an element behind a pop": `${filled(3)} a.pop(); const x = a[2]; return x === undefined ? 5 : 6;`,
  "a loop that pops": `${filled(6)} let s = 0; for (let i = 0; i < a.length; i++) { a.pop(); const x = a[i]; if (x === undefined) s += 100; else s += x; } return s;`,
  "a loop that pops through another name": `${filled(6)} const b = a; let s = 0; for (let i = 0; i < a.length; i++) { b.pop(); const x = a[i]; if (x === undefined) s += 100; else s += x; } return s;`,
  "a pop of an element that may be a hole": `const a = []; a[2] = 1; a.pop(); const x = a.pop(); return x === undefined ? 1 : 2;`,
  "a missing element as the end of a slice": `${filled(5)} const b = []; b.push(1); return a.slice(b[4], b[3]).length;`,
  "a search for a missing element": `${filled(2)} const b = []; b.push(1); a.push(b[3]); return a.indexOf(b[4]);`,
  "includes over a hole": `const a = []; a[1] = 0 / 0; a.pop(); a.push(1); return a.includes(NaN) ? 1 : 2;`,
  "a slice that is stored elsewhere": `${filled(3)} const o = { p: a.slice(1) }; return o.p.length;`,
  "a slice of values that are not all numbers": `${filled(3)} const p = a.slice(1); p.push("x"); return p.length;`,
  "a method the table does not name": `${filled(3)} const b = a.concat(a); return b.length;`,
  "a method called with an argument it does not take": `${filled(3)} const x = a.pop(1); return x;`,
  "a prototype whose method the program replaces": `Array.prototype.reverse = function () { return 7; }; ${filled(3)} return a.reverse();`,
  "searches for nothing and a push of nothing": `${filled(3)} return a.indexOf() * 1000 + a.lastIndexOf() * 100 + (a.includes() ? 10 : 20) + a.push();`,
  "a number or something else": `const a = [], b = [], c = []; for (let i = 0; i < 4; i++) { a.push(i % 2 ? 1 : undefined); b.push(i % 2 ? 1 : "x"); c.push(i % 2 ? 1 : false); } return (a[0] === undefined ? 1 : 2) * 100 + (b[0] === "x" ? 1 : 2) * 10 + (c[0] === false ? 1 : 2);`,
};

describeVectorPrograms("#8537 number vector methods", VECTORS, REALM_ARRAYS);
