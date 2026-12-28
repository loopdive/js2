// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #1445: the string methods that take a number convert it with ToNumber (§7.1.4), which throws a TypeError for a
 * BigInt. Test262: built-ins/String/prototype/{indexOf,charAt,slice,substring,padStart,padEnd,repeat}/.
 */
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

itAnswersAsNode([
  [
    "a BigInt for a number throws a TypeError",
    `export function indexOf() { return "".indexOf("", 0n); }
     export function charAt() { return "x".charAt(0n); }
     export function padStart() { return "x".padStart(5n); }
     export function padEnd() { return "x".padEnd(5n); }
     export function repeat() { return "x".repeat(2n); }
     export function substring() { return "abc".substring(0n); }
     export function slice() { return "abc".slice(0n); }`,
    { indexOf: [], charAt: [], padStart: [], padEnd: [], repeat: [], substring: [], slice: [] },
  ],
  [
    "numbers convert to an integer",
    `export function indexOf() { return "abc".indexOf("b"); }
     export function charAtNaN() { return "abc".charAt(NaN); }
     export function charAtInfinity() { return "abc".charAt(Infinity); }
     export function repeatNaN() { return "x".repeat(NaN); }
     export function padStart() { return "x".padStart(3, "0"); }
     export function sliceFromEnd() { return "abc".slice(-2); }`,
    { indexOf: [], charAtNaN: [], charAtInfinity: [], repeatNaN: [], padStart: [], sliceFromEnd: [] },
  ],
]);
