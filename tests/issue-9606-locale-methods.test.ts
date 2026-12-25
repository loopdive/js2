// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9606 — toLocaleString, localeCompare and the locale case methods come from the library of `Intl`. The compiled programs
// that need its data are in ./issue-9606-compiled-*.test.ts, for the memory of a test worker.
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { localeMethods } from "../src/compiler/locale-methods.js";
import { ts } from "../src/ts-api.js";
import { linkedIntlLibrary } from "./helpers/intl-library.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { failingFiles } from "./helpers/temporal-test262.js";

const LISTS = "Array.toLocaleString,Number.toLocaleString,TypedArray.toLocaleString";

describe("the parts a program needs", () => {
  const parts = (code: string, dynamicCode: readonly string[] = []): string => {
    const ast = analyzeMultiSource({ "test.ts": code }, "test.ts");
    const parse = (text: string) => ts.createSourceFile("code.js", text, ts.ScriptTarget.Latest, true);
    return [...localeMethods(ast, dynamicCode.map(parse))].sort().join();
  };

  it.each([
    ["(5).toLocaleString()", "Number.toLocaleString/en"],
    ["(5).toLocaleString(undefined)", "Number.toLocaleString/en"],
    ["(5)['toLocaleString']('en-US')", "Number.toLocaleString/en"],
    ["(5).toLocaleString('de')", "Number.toLocaleString"],
    ["(5).toLocaleString('en', { style: 'percent' })", "Number.toLocaleString"],
    ["(5).toLocaleString() + (5).toLocaleString('de')", "Number.toLocaleString"],
    ["5n.toLocaleString()", "BigInt.toLocaleString/en"],
    ["new Date().toLocaleTimeString()", "Date.toLocaleString/en"],
    ["new Date().toLocaleDateString('de')", "Date.toLocaleString"],
    ["declare const d: Date | undefined; d?.toLocaleString()", "Date.toLocaleString/en"],
    ["Number.prototype.toLocaleString.call(5)", "Number.toLocaleString"],
    ["const { toLocaleString } = Number.prototype", "Number.toLocaleString"],
    ["declare const x: any; x.toLocaleString()", "Number.toLocaleString/en"],
    ["declare const x: any; x.toLocaleString(); Date.now()", "Number.toLocaleString/en"],
    [
      "declare const x: any; x.toLocaleString(new Date())",
      "Array.toLocaleString,Date.toLocaleString,Number.toLocaleString,TypedArray.toLocaleString",
    ],
    ["declare const x: any; x.toLocaleString(); 5n", "BigInt.toLocaleString/en,Number.toLocaleString/en"],
    ["declare const x: number | string; x.toLocaleString()", "Number.toLocaleString/en"],
    ["[5].toLocaleString()", "Number.toLocaleString/en"],
    ["[5].toLocaleString('de')", LISTS],
    ["new Uint8Array(1).toLocaleString('de')", LISTS],
    ["'a'.localeCompare('b')", "String.localeCompare"],
    ["'a'.toLocaleUpperCase('tr')", "String.toLocaleCase"],
    ["'a'.toLocaleUpperCase()", ""],
    ["'a'.toLocaleString()", ""],
    ["({}).toLocaleString()", ""],
    ["class A { toLocaleString(l: string) { return l; } } new A().toLocaleString('de')", ""],
    ["class A { localeCompare(l: string) { return l; } } new A().localeCompare('de')", ""],
    ["Number.prototype.toLocaleString = () => 'x'", ""],
    ["const names = ['toLocaleString']", ""],
  ])("%s", (code, expected) => expect(parts(code)).toBe(expected));

  it("counts the code that the program runs from a text", () => {
    expect(parts("eval('x.toLocaleDateString(); new Date')", ["x.toLocaleDateString(); new Date"])).toBe(
      "Date.toLocaleString/en",
    );
  });
});

it("answers in English without the data of Intl as with it", () => {
  const numbers = `NaN, 0, -0, 1 / 0, -1 / 0, 1e21, -1.2345e25, 1.5e-7, 1e-6, 999.9995, 999999.9999, 0.9995, 1.0005, 0.0005,
    0.00049, -0.0001, 1.5, 1.25, 1234, 5e-324, 1.7976931348623157e308, 9007199254740991, 123456789012.3456`;
  const times =
    "0, NaN, -6e13, -62135596800000, -62167219200000, -62198755200000, 864e13, -864e13, 432e5, 36e5, 86399999";
  const code = `[
    ...[${numbers}].map((x) => x.toLocaleString()),
    ...[0n, 999n, -1000n, 123456789012345678901n].map((x) => x.toLocaleString()),
    ...[${times}].map((t) => new Date(t)).flatMap((d) => [d.toLocaleString(), d.toLocaleDateString(), d.toLocaleTimeString()]),
  ].join("|")`;
  const answer = (names?: readonly string[]) => runInNewContext(`(() => {${linkedIntlLibrary(names)}})();${code}`);
  // The library of Intl knows no time zone of the system yet, and so has UTC.
  vi.stubEnv("TZ", "UTC");
  const small = answer(["Number.toLocaleString/en", "BigInt.toLocaleString/en", "Date.toLocaleString/en"]);
  vi.unstubAllEnvs();
  expect(small).toBe(answer());
});

describe("test262 in node, with English as the only language", () => {
  /** The files that need German, or `$262.detachArrayBuffer`. */
  const LATER: Record<string, readonly string[]> = {
    "intl402/BigInt/prototype/toLocaleString": ["de-DE.js"],
    "built-ins/TypedArray/prototype/toLocaleString": ["BigInt/detached-buffer.js", "detached-buffer.js"],
  };
  it.each([
    "intl402/Array/prototype/toLocaleString",
    "intl402/Number/prototype/toLocaleString",
    "intl402/BigInt/prototype/toLocaleString",
    "intl402/Date/prototype",
    "intl402/String/prototype",
    "intl402/TypedArray/prototype/toLocaleString",
    "built-ins/Array/prototype/toLocaleString",
    "built-ins/Number/prototype/toLocaleString",
    "built-ins/BigInt/prototype/toLocaleString",
    "built-ins/Date/prototype/toLocaleString",
    "built-ins/Date/prototype/toLocaleDateString",
    "built-ins/Date/prototype/toLocaleTimeString",
    "built-ins/String/prototype/localeCompare",
    "built-ins/String/prototype/toLocaleLowerCase",
    "built-ins/String/prototype/toLocaleUpperCase",
    "built-ins/TypedArray/prototype/toLocaleString",
  ])("%s", (name) => {
    const directory = new URL(`../test262/test/${name}/`, import.meta.url);
    const { count, failures } = failingFiles(linkedIntlLibrary(), directory);
    expect(count).toBeGreaterThan(0);
    expect(Object.keys(failures)).toEqual(LATER[name] ?? []);
  });
});

it("writes numbers, lists and dates in a compiled program that has no Intl", async () => {
  const code = `var out = [1234.5, 12345678n, -0.0005, [1234, null, "a"], new Date(NaN), new Date(0)]
    .map((x) => x.toLocaleString("en-US")).join("|") + new Date(3e12).getFullYear().toLocaleString();`;
  await agreesWithNode(code, true, runnerOptions());
}, 120_000);
