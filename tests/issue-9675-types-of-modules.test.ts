// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9675) The modules of a program are analysed together, before the final checker, and keep the methods they had. */
import { describe, expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { standaloneSourceAnalysis } from "../src/compiler/prepared-source-analysis.js";
import { compileMulti } from "../src/index.js";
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

  it.each(["standalone", "linear"] as const)("answers as before on %s", async (target) => {
    const files = { "./lib.js": LIBRARY, "./main.js": MAIN };
    const result = await compileMulti(files, "./main.js", {
      ir: true,
      allowJs: true,
      skipSemanticDiagnostics: true,
      target,
    });
    expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
    const { instance } = await WebAssembly.instantiate(result.binary, {});
    expect((instance.exports.run as () => number)()).toBe(31);
  });
});
