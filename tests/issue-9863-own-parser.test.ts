// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #9863 — js2 reads programs with its own copy of TypeScript's parser.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import typescript from "typescript";
import { describe, expect, it } from "vitest";
import { analyzeFiles } from "../src/checker/index.js";
import { compile } from "../src/index.js";
import { ts } from "../src/ts-api.js";

const root = join(import.meta.dirname, "..");

/** A tree as data: every property of every node, with a number in the place of a node that was there before. */
function asData(value: unknown, seen = new Map<object, number>()): unknown {
  if (typeof value === "function") return "function";
  if (typeof value !== "object" || value === null) return value;
  const known = seen.get(value);
  if (known !== undefined) return { same: known };
  seen.set(value, seen.size);
  if (value instanceof Map) return [...value].map(([key, item]) => [key, asData(item, seen)]);
  return [value.constructor?.name, Object.entries(value).map(([key, item]) => [key, asData(item, seen)])];
}

describe("#9863 js2's own copy of TypeScript's parser", () => {
  it("is what the script writes from the installed package", () => {
    execFileSync(process.execPath, [join(root, "scripts/import-typescript-syntax.mjs"), "--check"], { stdio: "pipe" });
    expect(ts.version).toBe(typescript.version);
  });

  it.each([
    [
      "annotations.ts",
      "abstract class A<T extends B> { constructor(private x?: T) { super(); } } enum E { a = 1 << 2 }",
    ],
    [
      "later.js",
      "async function* f({ a = 1, ...b }) { for await (const x of a?.b ?? c) yield* x; } /** @type {A} */ let y;",
    ],
    ["markup.tsx", "const a = <A b={1} {...c}>text {d}<></></A>;"],
    ["data.json", '{ "a": [1, true, null], "b": "\\u0041" }'],
    ["texts.js", "tag`a${1}\\u{41}`; /(?<n>[\\w--a])/v; '\\x41'; 1_000n; #!x"],
    ["broken.ts", "class { let = ; function ( } `${"],
    ["mark.ts", "\u{feff}#!/usr/bin/env node\nimport type { A } from './a' with { type: 'x' };\nexport = A;"],
  ])("reads %s as the package does", (name, text) => {
    const trees = [ts, typescript].map((parser) => parser.createSourceFile(name, text, ts.ScriptTarget.ESNext, true));
    expect(asData(trees[0])).toEqual(asData(trees[1]));
    expect(trees[0]!.statements.map((statement) => statement.getText())).toEqual(
      trees[1]!.statements.map((statement) => statement.getText()),
    );
  });

  it("numbers kinds and flags as the type checker does", () => {
    for (const name of ["SyntaxKind", "NodeFlags", "ModifierFlags", "SymbolFlags", "TypeFlags", "ObjectFlags"] as const)
      expect(ts[name]).toEqual(typescript[name]);
  });

  it("gives its trees to the type checker for files on disk", () => {
    const folder = mkdtempSync(join(tmpdir(), "own-parser-"));
    try {
      writeFileSync(join(folder, "other.ts"), "export const word = 'a' as string;");
      writeFileSync(join(folder, "entry.ts"), "import { word } from './other';\nexport const size = word.length;");
      const { entryFile, sourceFiles, checker, diagnostics } = analyzeFiles(join(folder, "entry.ts"));
      const { constructor: ownFile } = ts.createSourceFile("a.ts", "", ts.ScriptTarget.ESNext);
      expect(sourceFiles.map((file) => file.constructor === ownFile)).toEqual([true, true]);
      expect(diagnostics).toEqual([]);
      const { name } = (entryFile.statements[1] as ts.VariableStatement).declarationList.declarations[0]!;
      expect(checker.typeToString(checker.getTypeAtLocation(name))).toBe("number");
    } finally {
      rmSync(folder, { recursive: true });
    }
  });

  it("reports a syntax error with its text and place", async () => {
    const { success, errors } = await compile("let a = ;", { fileName: "a.js", target: "standalone" });
    expect(success).toBe(false);
    expect(errors[0]).toMatchObject({ message: "Expression expected.", line: 1, column: 9 });
  });

  it("leaves the package to the type checker's module", () => {
    // The old compiler (src/codegen, #8896) still imports it and goes as a whole.
    const sources = readdirSync(join(root, "src"), { recursive: true, encoding: "utf8" })
      .filter((name) => name.endsWith(".ts") && !name.endsWith(".d.ts") && !name.startsWith("codegen/"))
      .map((name) => ({ name, text: readFileSync(join(root, "src", name), "utf8") }));
    const those = (pattern: RegExp) => sources.filter(({ text }) => pattern.test(text)).map(({ name }) => name);
    expect(those(/^(?:import (?!type )|export |\}).*from "typescript";/m).sort()).toEqual([
      "frontend/typescript-names.ts",
      "type-checker.ts",
    ]);
    // `ts` has these of the package, for test files alone.
    const ofPackage =
      /^(?!\s*(?:\/\/|\*)).*\bts\.(?:create(?:CompilerHost|Program)|getPreEmitDiagnostics|transpile(?:Module)?)\(/m;
    expect(those(ofPackage)).toEqual([]);
  });
});
