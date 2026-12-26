// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9675) The modules of a program are analysed together, before the final checker, and keep the methods they had. */
import { describe, expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { standaloneSourceAnalysis } from "../src/compiler/prepared-source-analysis.js";
import { compileMulti } from "../src/test262/test262-prepared-entry.js";
import { ts } from "../src/ts-api.js";

const LIBRARY = `
  export function Box(w, h) { this.w = w; this.h = h; }
  const methods = Box.prototype;
  methods.area = function () { return this.scaled(this.w) * this.h; };
  methods.scaled = function (n) { return n * 2; };
  export function largest(boxes) { let most = 0; for (const box of boxes) most = larger(most, box.area()); return most; }
  function larger(a, b) { return a > b ? a : b; }
  export function each(list, visit) { for (let i = 0; i < list.length; i++) visit(list[i]); }`;
const MAIN = `import { Box, each, largest } from "./lib.js";
  let sum = 0;
  export function run() { each([3, 4], (n) => { sum += n; }); return sum + largest([new Box(1, 2), new Box(3, 4)]); }`;

/** (#9700) Whoever loads this has other iterators. */
const REPLACES = 'Array.prototype[Symbol.iterator] = function* () { yield "own"; };';
const ADDS = `export function last(list) { let last = 0; for (const x of list) last = x; return last; }
  export function add(a, b) { return a + b; }`;
const ADDING = `import { add, last } from "./lib.js";
  export function run() { return +(add(last([1, 2]), "").length); }`;

const wholeProgram = { kind: "prepared-program-required", version: 1 } as const;
const typesIn = (files: Record<string, string>): string[] => {
  const { sourceFiles } = analyzeMultiSource(files, "main.js", undefined, {
    allowJs: true,
    ...standaloneSourceAnalysis(),
  });
  const typed: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isParameter(node) && node.type) typed.push(`${node.name.getText()}: ${ts.SyntaxKind[node.type.kind]}`);
    ts.forEachChild(node, visit);
  };
  sourceFiles.forEach(visit);
  return typed;
};

describe("#9675: the types of a program of several modules", () => {
  it("follows objects from module to module", () => {
    expect(typesIn({ "lib.js": LIBRARY, "main.js": MAIN })).toEqual(
      expect.arrayContaining(["a: NumberKeyword", "b: NumberKeyword"]),
    );
  });

  it("gives a method of a prototype no form of its own", () => {
    expect(typesIn({ "lib.js": LIBRARY, "main.js": MAIN }).filter((each) => each.startsWith("n:"))).toHaveLength(1);
  });

  it("proves nothing of modules that ask for code which is not there", () => {
    const main = `${MAIN} export const later = () => import("./other.js");`;
    expect(typesIn({ "lib.js": LIBRARY, "main.js": main })).not.toContain("b: NumberKeyword");
  });

  it("trusts no built-in that another module replaces", () => {
    const typeOfSum = (main: string) => typesIn({ "lib.js": ADDS, "main.js": main }).filter((each) => /^a:/.test(each));
    expect(typeOfSum(ADDING)).toEqual(["a: NumberKeyword"]);
    expect(typeOfSum(`${ADDING} ${REPLACES}`)).toEqual([]);
  });

  it.each([
    ["standalone", "answers as before", LIBRARY, MAIN, 31],
    ["linear", "answers as before", LIBRARY, MAIN, 31],
    ["standalone", "runs the iterator of the program", ADDS, `${ADDING} ${REPLACES}`, 3],
    ["linear", "runs the iterator of the program", ADDS, `${ADDING} ${REPLACES}`, 3],
  ] as const)("%s %s", async (target, _, library, main, answer) => {
    const files = { "./lib.js": library, "./main.js": main };
    const options = { allowJs: true, skipSemanticDiagnostics: true, target, wholeProgram } as const;
    const result = await compileMulti(files, "./main.js", options);
    expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
    const { instance } = await WebAssembly.instantiate(result.binary, {});
    expect((instance.exports.run as () => number)()).toBe(answer);
  });
});
