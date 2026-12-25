// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9022) Random functions of typed numbers, booleans and strings. Without the types the same module has to answer the
// same, so a proof that rests on a type is compared with the check that stands in for it.

import { seededPick } from "./seeded-pick.js";

const NUMBERS = [
  "0",
  "1",
  "-1",
  "7",
  "0.5",
  "-0",
  "NaN",
  "Infinity",
  "2147483647",
  "-2147483648",
  "4294967296",
  "1e21",
];
const TEXTS = ['""', '"a"', '"12"', '"-0.5"', '"é漢"'];
const ARITHMETIC = ["+", "-", "*", "/", "%", "%"];
const INTEGER = ["|", "&", "^", "<<", ">>", ">>>"];
const COMPARISONS = ["<", "<=", ">", ">=", "===", "!=="];

/** The typed function `name` of `seed`. It may call the ones in `earlier`. */
function typedFunction(name: string, seed: number, earlier: readonly string[]): string {
  const pick = seededPick(seed);
  const number = (depth: number): string =>
    depth === 0
      ? pick(["p", "q", "n", "m", "i", `(${pick(NUMBERS)})`])
      : pick<() => string>([
          () => number(0),
          () => `(${number(depth - 1)} ${pick(ARITHMETIC)} ${number(depth - 1)})`,
          () => `(${number(depth - 1)} ${pick(INTEGER)} ${number(depth - 1)})`,
          () => `(${truth(depth - 1)} ? ${number(depth - 1)} : ${number(depth - 1)})`,
          () => `Math.${pick(["floor", "abs", "sqrt", "trunc"])}(${number(depth - 1)})`,
          () => `Math.${pick(["min", "max", "imul"])}(${number(depth - 1)}, ${number(0)})`,
          () => `${text()}.length`,
          () =>
            earlier.length === 0 ? number(0) : `${pick(earlier)}(${number(0)}, ${number(0)}, ${truth(0)}, ${text()})`,
        ])();
  const truth = (depth: number): string =>
    depth === 0
      ? pick(["flag", "seen", "true", "false"])
      : pick([
          `(${number(depth - 1)} ${pick(COMPARISONS)} ${number(depth - 1)})`,
          `!${truth(depth - 1)}`,
          `(${text()} ${pick(["===", "!=="])} ${text()})`,
          truth(0),
        ]);
  const text = (): string => pick(["s", "t", pick(TEXTS)]);
  const step = (): string =>
    pick([
      `n = ${number(2)};`,
      `m = ${number(2)};`,
      `n ${pick(["+=", "-=", "*=", "%=", "|="])} ${number(1)};`,
      `m++;`,
      `seen = ${truth(2)};`,
      `if (${truth(1)}) n = ${number(1)}; else m = ${number(1)};`,
      `if (${truth(1)}) ${pick(["break", "continue"])};`,
    ]);
  const steps = Array.from({ length: pick([2, 3, 4, 5]) }, step).join(" ");
  return `export function ${name}(p: number, q: number, flag: boolean, s: string): number {
  let n: number = ${pick(["p", "q", "0", "p % 10"])}; let m: number = 0; let h: number = 0; let seen: boolean = flag; const t: string = ${pick(["s", `s + ${pick(TEXTS)}`, "s + s"])};
  for (let i: number = 0; i < ${pick([1, 4, 9])}; i++) { n = (n + ${number(1)}) % ${pick(["q", "7", "-3", "2.5", "i + 1", "p"])}; h = (h * 31 + (n | 0) + p % 7) % 65521; ${steps} }
  if (h !== h) h = q % 5;
  return n === n ? ${pick(["n", "seen ? n : -n", "n + h", "t.length + n"])} : h;
}
`;
}

const NUMBER_ARGUMENTS = "[0, 1, -3, 2.5, -0, NaN, Infinity, 2147483647, -2147483648, 4294967295, 1e300]";

export interface RandomTypedProgram {
  /** The typed module. */
  readonly typed: string;
  /** A JavaScript module without its import: `run0` … call one typed function each with many arguments. */
  readonly driver: string;
  readonly functions: readonly string[];
  readonly entries: readonly string[];
}

/** The program of `count` functions from `seed` on. */
export function randomTypedProgram(seed: number, count: number): RandomTypedProgram {
  const functions = Array.from({ length: count }, (_, i) => `typed${i}`);
  const typed = functions.map((name, i) => typedFunction(name, seed + i, functions.slice(Math.max(0, i - 1), i)));
  const driver = functions.map(
    (name, i) => `export function run${i}() {
  const numbers = ${NUMBER_ARGUMENTS}; let h = 7;
  for (let i = 0; i < numbers.length; i++) for (let j = 0; j < numbers.length; j++) {
    const v = ${name}(Number(numbers[i]), Number(numbers[j]), i > j, j % 2 === 0 ? "ab" : "");
    const s = v === 0 && 1 / v < 0 ? "-0" : String(v);
    for (let k = 0; k < s.length; k++) h = (h * 31 + s.charCodeAt(k)) % 1000003;
  }
  return h;
}
`,
  );
  return { typed: typed.join(""), driver: driver.join(""), functions, entries: functions.map((_, i) => `run${i}`) };
}
