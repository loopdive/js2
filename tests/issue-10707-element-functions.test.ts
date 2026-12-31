// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10707: a loop takes copies of the small functions that read or write elements of its arrays. Each program below gives
// its loops arrays of every kind and is checked against node.
import { describe, expect, it } from "vitest";
import { agreesOnEveryArray, agreesOnEveryTypedArray, loopsOf } from "./helpers/array-loop-programs.js";

const SLOW = 300_000;

/** Functions that name elements of what they get, with a call of each. */
const READS: Readonly<Record<string, readonly [string, string]>> = {
  "an element": ["function read(b, i) { return b[i]; }", "read(a, i)"],
  "two bytes as one number": ["function read(b, o) { return b[o] | (b[o + 1] << 8); }", "read(a, i)"],
  "an element past the end": ["function read(b, o) { return b[o + 9] || b[o - 1]; }", "read(a, i)"],
  "the last element": ["function read(b, i) { return b[b.length - 1 - i]; }", "read(a, i)"],
  "a kind of character": ["function read(b, i) { const c = b[i]; return c >= 1 && c <= 3 ? 1 : 0; }", "read(a, i)"],
  "an element that it converts first": ["function read(b, i) { return +b[i] + b[i]; }", "read(a, i)"],
  "an element of another array": ["function read(b, i) { return b[i] - i; }", "read(a, i) * read([1, 2, 3], i)"],
  "an element of a key of any kind": ["function read(b, i) { return b[i]; }", "read(a, k)"],
  "a branch that returns": ["function read(b, i) { if (i > 1) return b[0]; return b[i]; }", "read(a, i)"],
  "a variable that it changes": ["function read(b, i) { var s = 1; s += b[i]; i = 0; return s + b[i]; }", "read(a, i)"],
  "a call of itself": ["function read(b, i) { return i > 0 ? read(b, i - 1) : b[i]; }", "read(a, i)"],
  "fewer values than it names": ["function read(b, i, d) { return b[i] + d; }", "read(a, i)"],
  "more values than it names": ["function read(b, i) { return b[i]; }", "read(a, i, put(i))"],
  "its arguments": ["function read(b, i) { return b[i] + arguments.length; }", "read(a, i)"],
  "its arguments as a default": ["function read(b, i, d = arguments.length) { return b[i] + d; }", "read(a, i)"],
  "its receiver": ["function read(b, i) { return b[i] + String(this); }", "read(a, i)"],
  "an exception": [
    "function read(b, i) { if (i === 1) throw new RangeError(String(b[i])); return b[i]; }",
    "read(a, i)",
  ],
  "a function that stands in for it": [
    "function read(b, i) { return b[i]; } read = function () { return 5; };",
    "read(a, i)",
  ],
};

const WRITES: Readonly<Record<string, readonly [string, string]>> = {
  "four bytes": [
    "function write(b, o, v) { b[o] = v; b[o + 1] = v >>> 8; b[o + 2] = v >>> 16; b[o + 3] = v >>> 24; }",
    "write(a, i, i * 77777)",
  ],
  "what another element holds": ["function write(b, o) { b[o] = b[o + 1] + 1; }", "write(a, i)"],
  "two elements that change places": [
    "function write(b, i, j) { var t = b[i]; b[i] = b[j]; b[j] = t; }",
    "write(a, i, 3 - i)",
  ],
  "a value of any kind": ["function write(b, o, v) { b[o] = v; }", "write(a, i, k)"],
};

/** One program with a loop for each function, whose names are its own. */
const program = (
  each: readonly (readonly [string, readonly [string, string]])[],
  loop: (call: string) => string,
): string =>
  each.map(([, [code, call]], at) => `${code}\n${loop(call)}`.replace(/\b(read|write)\b/g, `$1${at}`)).join("\n");

const sum = (call: string): string =>
  `each(function (a, k) { var s = 0; for (var i = 0; i < a.length && i < 9; i++) s += ${call}; return s; });`;
const change = (call: string): string =>
  `each(function (a, k) { a = a && a.slice ? a.slice() : a; for (var i = 0; i < 4; i++) ${call}; return String(a); });`;

describe("#10707 loops that call functions on elements", () => {
  const reads = Object.entries(READS);
  it.each([
    ["read arrays", () => agreesOnEveryArray(program(reads, sum))],
    ["read typed arrays", () => agreesOnEveryTypedArray(program(reads.slice(0, 9), sum))],
    ["write arrays", () => agreesOnEveryArray(program(Object.entries(WRITES), change))],
    ["write typed arrays", () => agreesOnEveryTypedArray(program(Object.entries(WRITES), change))],
  ])("%s", async (_, agrees) => agrees(), SLOW);

  const loops = ([code, call]: readonly [string, string]): Promise<number> =>
    loopsOf(`for (var i = 0; i < a.length; i++) s = s * 2 + ${call};`, code);

  it.each(reads.slice(0, 6))(
    "%s: the loop has a copy on Numbers, wherever the function stands",
    async (_, each) => {
      expect(await loops(each)).toBeGreaterThanOrEqual(2);
    },
    SLOW,
  );

  it(
    "calls that stay do not use up the room for copies",
    async () => {
      const stays = "function stays(b, i) { var s = 0; s += b[i]; if (s > 1) s++; return s; }";
      const calls = "s += stays(a, i);".repeat(40);
      const [read] = reads[0]![1];
      const copied = "var t = 0; for (var i = 0; i < a.length; i++) t = t * 2 + read(a, i); s += t;";
      expect(await loopsOf(`for (var i = 0; i < 2; i++) { ${calls} } ${copied}`, `${stays}\n${read}`)).toBeGreaterThan(
        await loopsOf(`for (var i = 0; i < 2; i++) { ${calls} } ${copied}`, `${stays}\n${read} read = read;`),
      );
    },
    SLOW,
  );
});
