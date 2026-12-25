// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9366) Which programs may pick a built-in by a name their text does not spell. */
import { describe, expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { namesBuiltinsAtRunTime } from "../src/compiler/run-time-names.js";

const picks = (source: string): boolean => {
  const { sourceFiles, checker } = analyzeMultiSource({ "input.js": source }, "input.js", undefined, { allowJs: true });
  return namesBuiltinsAtRunTime(sourceFiles, checker);
};

describe("a program picks a built-in by a value", () => {
  it.each([
    `for (const k in Math) Math[k]();`,
    `const f = (o, k) => o[k];`,
    `const { ["a" + "bs"]: abs } = Math;`,
    `Reflect.get(Math, name());`,
    `globalThis["Reflect"].get(Math, name());`,
    `Object.values(Object.getOwnPropertyDescriptors(Math))[0].value();`,
    `eval("1");`,
    `new Function("return 1");`,
    `with (Math) abs(1);`,
  ])("%s", (source) => expect(picks(source)).toBe(true));
});

describe("a program spells the built-ins it uses", () => {
  it.each([
    `const { abs, ["max"]: max } = Math; Math["min"](abs(1), max(2));`,
    `const list = [1, 2]; for (let i = 0; i < 2; i++) list[i] += list[1 - i];`,
    `const o = { [Symbol.iterator]() { return [][Symbol.iterator](); } }; [...o];`,
    `const { ...rest } = Math; Object.values({ ...Math, ...rest });`,
  ])("%s", (source) => expect(picks(source)).toBe(false));
});
