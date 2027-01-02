// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #10912: a binary search computes its middle in integers as soon as its ends are indexes, and a parameter that gets the
 * same constant from every call is that constant.
 */
import { describe, expect, it } from "vitest";
import {
  buildNumberProgram,
  expectedNumber,
  numberProgramSource,
  type NumberProgram,
} from "./helpers/number-programs.js";
import type { NativeModule } from "../src/native/decode-module.js";
import { commandSources } from "../src/native/command-sources.js";
import type { TranslatedModule } from "../src/native/module-to-llvm.js";
import { outlined } from "../src/native/llvm-definitions.js";
import { stableFunctionNames } from "../src/native/stable-names.js";
import { watFunction } from "./helpers/wat-functions.js";

/** `mixed` tells every digit of the answers, in their order. */
const SEARCHES = `
let mixed = 7;
function mix(x) { mixed = (mixed * 31 + (x !== x ? 77 : Object.is(x, -0) ? 78 : x === Infinity ? 79 : Math.trunc(x * 8))) % 1000003; }
function search(list, key, low, high) {
  let turns = 0;
  while (low <= high) {
    const middle = low + ((high - low) >> 1);
    if (++turns > 70) return -1000;
    mix(middle);
    const found = list[middle];
    if (found < key) low = middle + 1;
    else if (found > key) high = middle - 1;
    else return found === key ? middle : -2000;
  }
  mix(low); mix(high);
  return ~low;
}
const sorted = []; for (let i = 0; i < 100; i++) sorted.push(i * 3);
function all(list, low, high) { for (let key = -4; key < 305; key += 7) mix(search(list, key, low, high)); return mixed; }
`;
const ENDS: readonly (readonly [string, string])[] = [
  ["0", "99"],
  ["0", "-1"],
  ["-0", "99"],
  ["5", "5"],
  ["-5", "99"],
  ["0.5", "99"],
  ["0", "99.5"],
  ["NaN", "99"],
  ["0", "Infinity"],
  ["-2147483648", "2147483647"],
  ["0", "4294967296"],
  ["1073741823", "1073741824"],
  ["0", "1073741823"],
  ["1073741823", "1073741823"],
  ["undefined", "99"],
  ["null", "99"],
];
/** Other ways to write the middle. The sum of both ends is past int32 for some of them. */
const MIDDLES = [
  "low + ((high - low) >>> 1)",
  "low + Math.floor((high - low) / 2)",
  "low + Math.trunc((high - low) / 3)",
  "low + Math.floor((high - low) / 0.5)",
  "(low + high) >> 1",
  "(low + high) >>> 1",
  "Math.floor((low + high) / 2)",
];
const withMiddle = (middle: string): string => SEARCHES.replace("low + ((high - low) >> 1)", middle);
/** Two ends that come closer, with steps that the list decides. */
const CLOSER = `
function closer(list, low, high) {
  let sum = 0;
  for (let turns = 0; low < high && turns < 200; turns++) {
    sum += (list[low] ?? 1) - (list[high] ?? 2) * 3;
    if (list[low] < 50) low++; else high--;
    if (sum > 1e6) sum = 0;
  }
  return sum * 8 + low + high / 2;
}
`;
/** `from` is missing in all calls, `by` is always the same text, `deep` comes from a call of the function itself. */
const SAME_ARGUMENTS = `
function pick(list, key, from, by, deep) {
  let at = from ?? 0;
  if (by === "x" && deep === -0 && Object.is(deep, -0)) at++;
  for (; at < list.length; at++) if (list[at] === key) return at;
  return key > 0 ? pick(list, key - 1, from, by, deep) : -1;
}
function other(value, kind) { return typeof kind === "undefined" ? value : typeof kind === "string" ? 2 : 3; }
function never(a, b) { return never(b, a); }
function zero(x) { return 1 / x; }
`;
const programs: Readonly<Record<string, NumberProgram>> = {
  ...Object.fromEntries(
    // A single call, whose ends are constants.
    [ENDS[0]!, ENDS[5]!, ENDS[10]!].map(([low, high]) => [
      `from ${low} to ${high}`,
      [SEARCHES, `return all(sorted, ${low}, ${high});`] as const,
    ]),
  ),
  "all ends in one program": [
    SEARCHES,
    ENDS.map(([low, high]) => `all(sorted, ${low}, ${high});`).join("") + "return mixed;",
  ],
  ...Object.fromEntries(
    MIDDLES.map((middle) => [
      `the middle ${middle}`,
      [
        withMiddle(middle),
        ENDS.map(([low, high]) => `all(sorted, ${low}, ${high});`).join("") + "return mixed;",
      ] as const,
    ]),
  ),
  "ends that come closer": [
    SEARCHES + CLOSER,
    ENDS.map(([low, high]) => `mix(closer(sorted, ${low}, ${high}));`).join("") + "return mixed;",
  ],
  "the same arguments": [
    SAME_ARGUMENTS,
    `return pick([5,6,7],7,undefined,"x",-0)*100+pick([5,6,7],9,undefined,"x",-0)*10+(pick([],0,undefined,"x",-0))+other(4)*1000+other(5)*10000;`,
  ],
  "different arguments": [
    SAME_ARGUMENTS,
    `return other(4)*1000+other(5,"a")*100+other(5,1)*10+(zero(-0)<0?1:0)+(zero(0)>0?2:0);`,
  ],
};

describe.each(["wasmgc", "linear"] as const)("#10912 binary searches on %s", (backend) => {
  it.each(Object.entries(programs))("%s", async (_name, program) => {
    const source = numberProgramSource(program);
    const answer = expectedNumber(source);
    const built = await buildNumberProgram(source, backend);
    expect(built.value).toBe(answer);
    expect(built.run()).toBe(expectedNumber(`${source.replace("return +body()", "body(); return +body()")}`));
  });
});

async function watOf(program: NumberProgram): Promise<string> {
  const { wat } = await buildNumberProgram(numberProgramSource(program), "linear", false, { emitWat: true });
  return wat!;
}

/** The check in front of a loop is the one place that masks a number with the greatest index. */
it.each([
  "all ends in one program",
  ...MIDDLES.filter((m) => !m.includes("0.5")).map((m) => `the middle ${m}`),
  "ends that come closer",
])("checks the ends in front of the loop: %s", async (name) => {
  expect(await watOf(programs[name]!)).toMatch(/i32\.const 1073741823\b/);
});

/** Whether the counters of `name`, from `from ?? 2` on, are integers. */
async function countsInIntegers(program: NumberProgram, name: string): Promise<boolean> {
  return !watFunction(await watOf(program), name).includes("f64.trunc");
}

it("knows an argument that no call passes", async () => {
  const first = `function first(list, from) { let s = 0; for (let i = from ?? 2; i < 9; i++) s += list[i % 3]; return s; }`;
  const calls = (last: string): NumberProgram => [
    first,
    `return first(JSON.parse("[1,2,3]")) + first(JSON.parse("[4,5,6]")${last});`,
  ];
  expect(await countsInIntegers(calls(""), "first$guessed")).toBe(true);
  expect(await countsInIntegers(calls(", 1"), "first$guessed")).toBe(false);
});

it("does not ask a function that only its versions for callbacks replace", async () => {
  const functions = `
    function helper(list, k, from) {
      let s = k;
      for (let i = from ?? 2; i < 9; i++) s += list[i % 3] * k;
      for (let i = from ?? 1; i < 7; i++) s -= list[i % 2] / (k + 1);
      return s;
    }
    function each(list, f, from) {
      let s = 0;
      for (let i = 0; i < list.length; i++) { s += f(list[i]); s += helper(list, i, from); }
      return s;
    }`;
  const body = `let t = 0; return each(JSON.parse("[1,2,3]"), (x) => { t += x; return t; }) + each(JSON.parse("[4,5,6]"), (x) => { t -= x; return t * 2; });`;
  expect(await countsInIntegers([functions, body], "helper$guessed")).toBe(true);
});

it("keeps the version for all other values out of its entry", () => {
  const names = ["get_general", "Officer.general", "f$general", `${"long".repeat(20)}$general`];
  const module = { functionTypes: [0, 0, 0, 0], names: new Map(names.entries()) };
  expect(stableFunctionNames(module as unknown as NativeModule).map(outlined)).toEqual([false, false, true, true]);
});

it("declares what belongs to such a version in each object that names it", () => {
  const program: TranslatedModule = {
    functions: Array.from({ length: 12 }, (_, i) => ({
      head: `i32 @fn_f.general.${i}()`,
      body: " ".repeat(90_000) + "ret i32 load (ptr @global0.fn_f.general.0)",
    })),
    variables: [{ name: "@global0.fn_f.general.0", kind: "global", type: "i32", value: "1" }],
    start: [],
    frame: (lines) => lines.join("\n"),
  };
  const texts = Object.values(commandSources(program)).filter((text) => text.includes("load"));
  expect(texts.length).toBeGreaterThan(1);
  for (const text of texts) expect(text).toMatch(/^@global0\.fn_f\.general\.0 = /m);
});
