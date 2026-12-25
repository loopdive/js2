// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #9237: a local that holds an element of an array, and gives a value to store into it, keeps the array a vector. For
 * TypeScript the types of the two depend on each other, and it answers `any` for both.
 */
import { describeVectorPrograms, filled } from "./helpers/number-vector-programs.js";

const SUM = "let r = 0; for (let k = 0; k < a.length; k++) r = (r * 31 + a[k]) % 100003; return r;";
const EACH = "for (let i = 0; i < a.length; i++)";
const FILL = filled(9, "i * 7 % 5");

describeVectorPrograms(
  "#9237 locals with elements",
  {
    "an element changed and stored back": `${FILL} ${EACH} { const t = a[i]; a[i] = t + 1; } ${SUM}`,
    "a chain of such locals": `${FILL} ${EACH} { const t = a[i]; const u = t * 2; let v = u - 1; v += t; a[i] = v; } ${SUM}`,
    "two arrays that fill each other": `${FILL} const b = [0, 0, 0, 0, 0, 0, 0, 0, 0]; for (let i = 0; i < 9; i++) { const t = a[i]; b[i] = t + 1; const u = b[i]; a[i] = u * 2; } ${SUM}`,
    "a local that starts at the length": `${FILL} for (let i = a.length - 1; i > 0; i--) a[i] = a[i - 1] + i; ${SUM}`,
    "a local that takes one of two elements": `${FILL} for (let i = 1; i < a.length; i++) { const t = a[i] > a[i - 1] ? a[i] : a[i - 1]; a[i] = t; } ${SUM}`,
    "a value whose type depends on itself": `const a = []; a.push(1); a.push(1); for (let i = 2; i < 30; i++) { const next = a[i - 1] + a[i - 2]; a.push(next); } ${SUM}`,
  },
  {
    "a local that takes a string later": `${FILL} let n = 0; ${EACH} { let t = a[i]; a[i] = t + 1; if (i === 3) t = "x"; if (t === "x") n++; } return n * 10 + a[2];`,
    "an array that takes a string through the local": `${FILL} let n = 0; ${EACH} { const t = a[i]; a[i] = i === 4 ? "k" + t : t + 1; } ${EACH} if (typeof a[i] === "string") n++; return n;`,
    "an array another function takes": `const g = (v) => { v[1] = "s"; }; ${FILL} g(a); const t = a[1]; a[2] = t + "1"; return a[2] === "s1" ? 1 : 2;`,
    "a missing element that is told apart": `${FILL} const t = a[20]; a[1] = t === undefined ? 5 : 6; return a[1];`,
  },
);
