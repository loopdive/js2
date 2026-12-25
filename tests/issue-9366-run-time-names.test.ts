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
    // Keys that look like numbers and are texts.
    `const call = (o, k = 0) => o[k](3, 4); call(Math, ["hy", "pot"].join(""));`,
    `let k = 0; k = ["cb", "rt"].join(""); Math[k](27);`,
    `class Sorter { by = 0; run(o) { return o[this.by](3, 4); } } const s = new Sorter(); s.by = name(); s.run(Math);`,
    // Built-ins made enumerable.
    `Object.defineProperty(Math, name(), { enumerable: true }); Object.values(Math)[0](27);`,
    `Object.defineProperties(Math, shown); Object.values(Math)[0](27);`,
    `eval("1");`,
    `new Function("return 1");`,
    `with (Math) abs(1);`,
  ])("%s", (source) => expect(picks(source)).toBe(true));
});

describe("a program spells the built-ins it uses", () => {
  it.each([
    `const { abs, ["max"]: max } = Math; Math["min"](abs(1), max(2));`,
    `const list = [1, 2]; for (let i = 0; i < 2; i++) list[i] += list[1 - i]; list[list.length - 1]++;`,
    `const o = { [Symbol.iterator]() { return [].values(); } }; [...o];`,
    `const o = {}; Object.defineProperty(o, "k", { value: 1 }); for (const [k, v] of Object.entries(o)) print(k, v);`,
    `const { ...rest } = Math; Object.values({ ...Math, ...rest });`,
  ])("%s", (source) => expect(picks(source)).toBe(false));
});
