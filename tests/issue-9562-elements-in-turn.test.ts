// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9562: loops over the elements of a number vector, sums of popped elements, and elements as indexes of another one. */
import { describeVectorPrograms } from "./helpers/number-vector-programs.js";

const TELL =
  "let r = d.length; for (let k = 0; k < d.length; k++) { const t = d[k]; r = (r * 31 + (t === undefined ? 7 : t !== t ? 5 : t)) % 100003; } return r;";
/** `run` answers what `f` does, whose array `a` holds 0 to 6 in turn. */
const f = (body: string): string =>
  `return f(${50}); }\nfunction f(n) { const a = []; for (let i = 0; i < n; i++) a.push(i % 7); let q = 0; ${body}`;
const COUNTS = "const d = new Array(7).fill(0);";

describeVectorPrograms(
  "#9562 the elements of a number vector in turn",
  {
    "a loop over the elements": f(`for (const x of a) q = q * 3 % 1009 + x; return q;`),
    "a head with `let`": f(`for (let x of a) q += x * 2; return q;`),
    "an array of a known length": f(`const d = new Array(n).fill(0.5); for (const x of d) q += x; return q;`),
    "an array that grows while the loop runs": f(
      `for (const x of a) { if (a.length < 60) a.push(x + 1); q = (q * 3 + x) % 1009; } return q * 100 + a.length;`,
    ),
    "one that shrinks": f(`for (const x of a) { a.pop(); q = (q * 3 + x) % 1009; } return q * 100 + a.length;`),
    "elements stored while the loop runs": f(
      `let i = 0; for (const x of a) { if (i + 1 < a.length) a[i + 1] = x + 1; i++; q = (q * 3 + x) % 1009; } return q;`,
    ),
    "a return out of the loop": f(`for (const x of a) if (x === 5) return q; else q += x; return -4;`),
    "jumps out of two loops": f(
      `outer: for (const x of a) { for (const y of a) { if (y === 3) continue outer; if (x === 6) break outer; q += y; } } return q;`,
    ),
    "`break` and `continue`": f(`for (const x of a) { if (x > 4) break; if (x === 2) continue; q += x; } return q;`),
    "elements put into another array": f(`const d = []; for (const x of a) d.push(x * 2); ${TELL}`),
    "the sum of two popped elements": f(
      `const d = []; for (let i = 0; i < n; i++) { d.push(i); if (i % 3 === 2) { const x = d.pop(); const y = d.pop(); d.push(x + y); } } while (d.length > 0) q = q * 3 % 1009 + d.pop(); return q;`,
    ),
    "a sum of calls of `pop`": f(`a.push(a.pop() + a.pop()); a.push(a.pop() + 1); q = a.pop() + a.pop(); return q;`),
    "counts by element": f(`${COUNTS} for (let i = 0; i < a.length; i++) d[a[i]]++; ${TELL}`),
    "counts by the name of a loop": f(`${COUNTS} for (const x of a) d[x] += 2; ${TELL}`),
    "counts by a constant": f(
      `${COUNTS} for (let i = 0; i < a.length; i++) { const v = a[i]; d[v] = d[v] + 1; } ${TELL}`,
    ),
    "counts by masked numbers": f(
      `const m = []; for (let i = 0; i < n; i++) m.push(i * i & 15); const d = new Array(16).fill(0); for (const x of m) d[x]++; ${TELL}`,
    ),
    "a permutation": f(
      `const p = [2, 0, 1], d = [5, 6, 7]; for (let i = 0; i < p.length; i++) q = q * 10 + d[p[i]]; return q;`,
    ),
    "keys out of keys": f(
      `${Array.from({ length: 12 }, (_, k) => `const p${k} = [1, 2, 0];`).join(" ")} for (let i = 0; i < 3; i++) q = q * 3 + ${"0123456789ab".replace(/./g, (k) => `p${parseInt(k, 12)}[`)}i${"]".repeat(12)}; return q;`,
    ),
    "keys computed from keys": f(
      `const b = [], c = [], d = []; for (let i = 0; i < a.length; i++) b.push((a[i] + a[i] * 2) % 7); for (let i = 0; i < b.length; i++) c.push((b[i] + b[i] * 2) % 7); for (let i = 0; i < 7; i++) d.push(0); for (const x of c) if (x < d.length) d[x]++; ${TELL}`,
    ),
    "an array handed to a function that neither reads it nor returns anything": f(
      `const p = [1, 2, n]; g(p); for (const x of p) q += x; return q; }\nfunction g(p) { k(p); }\nfunction k(p) { const o = { a: 1 }; o.a = 2;`,
    ),
    "a key that names the next element": f(`const p = [0, 1, 2], d = [5, 6]; for (const x of p) d[x] = 3; ${TELL}`),
  },
  {
    "a loop over an array with a hole": f(
      `const d = []; d[0] = 1; d[3] = 2; for (const x of d) q = q * 3 + (x === undefined ? 1 : x); return q;`,
    ),
    "a head whose name takes another value": f(
      `for (let x of a) { if (x === 3) x = undefined; q += x === undefined ? 10 : x; } return q;`,
    ),
    "a head with `var`": f(`for (var x of a) q += x; return q + x;`),
    "an iterator that the program replaces": f(
      `Array.prototype[Symbol.iterator] = function* () { yield 5; }; for (const x of a) q += x; return q;`,
    ),
    "a `next` that the program replaces": f(
      `const p = Object.getPrototypeOf([].values()); let left = 3; p.next = () => ({ done: left-- === 0, value: 4 }); for (const x of a) q += x; return q;`,
    ),
    "a key below zero": f(`const p = [1, 2, -1]; ${COUNTS} for (const x of p) d[x] = 1; return d.length * 10 + d[-1];`),
    "a key that an update makes negative": f(
      `const p = [1, 2, 3]; p[1] -= 9; ${COUNTS} for (const x of p) d[x] = 1; return d.length * 10 + d[-7];`,
    ),
    "a key out of a hole": f(
      `const p = [1, 2, 3]; p[5] = 1; ${COUNTS} for (let i = 0; i < 6; i++) d[p[i]] = 1; return d.length * 10 + d["undefined"];`,
    ),
    "a key behind the end": f(
      `const p = [1, 2, 3]; ${COUNTS} for (let i = 0; i <= p.length; i++) d[p[i]] = 1; return d.length * 10 + d["undefined"];`,
    ),
    "a key that a callback made a fraction": f(
      `const p = [1, 2, 3].map((x) => x * 0.5); ${COUNTS} for (const x of p) d[x] = 1; return d.length * 10 + d[0.5];`,
    ),
    "a key computed from a head whose name takes another value": f(
      `const p = [1, 2]; ${COUNTS} for (let x of p) { x += 10; d[x | 0] = 1; } ${TELL}`,
    ),
    "a key computed from a head that a pattern stores into": f(
      `const p = [1, 2]; ${COUNTS} for (let x of p) { [x] = [-3]; d[Math.min(x, 3)] = 1; } return d.length * 10 + d[-3];`,
    ),
    "a key computed from a deleted element": f(
      `const p = [1, 2]; delete p[1]; const d = [7, 7, 7]; d[p[1] - 0] = 1; return d[0] * 10 + d[NaN];`,
    ),
    "a key computed from an element another function took away": f(
      `const p = [1, 2]; g(p); const d = [7, 7, 7]; d[p[1] - 0] = 1; return d[0] * 10 + d[NaN]; }\nfunction g(p) { p.pop();`,
    ),
    "a key computed from an array that was emptied": f(
      `const p = [1, 2]; p.length = 0; const d = [7, 7, 7]; d[p[1] - 0] = 1; return d[0] * 10 + d[NaN];`,
    ),
    "a key computed from an array of two names": f(
      `const p = [1, 2]; const o = n ? p : p; o.pop(); const d = [7, 7, 7]; d[p[1] - 0] = 1; return d[0] * 10 + d[NaN];`,
    ),
  },
);
