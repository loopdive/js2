// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9375) Asking for a name lazily must find every part of it in the same file at the same place.
import { expect, it } from "vitest";
import { ts } from "../src/ts-api.js";
import { analyzeMultiSource, isCurrentCompilerLibrarySourceFile } from "../src/checker/index.js";
import { globalNames } from "../src/checker/global-names.js";
import { libraryGlobals } from "../src/checker/library-globals.js";
import { DOM_LIB_NAME, HOSTLESS_LIB_NAME, isDomDeclaration } from "../src/checker/library-text.js";
import { standaloneSourceAnalysis } from "../src/compiler/prepared-source-analysis.js";

function analyze(indexedGlobals: boolean, platform: "none" | "web", text = "console.log(1)") {
  const result = analyzeMultiSource({ "entry.js": text }, "entry.js", undefined, {
    ...standaloneSourceAnalysis(),
    allowJs: true,
    skipSemanticDiagnostics: true,
    platform,
    indexedGlobals,
  });
  const file = result.program.getSourceFile(platform === "web" ? DOM_LIB_NAME : HOSTLESS_LIB_NAME)!;
  // Bind the program before reading the global tables.
  result.checker.getSymbolAtLocation(result.entryFile);
  return { file, names: globalNames(result.program) };
}

function details(symbol: ts.Symbol, file: ts.SourceFile) {
  const spans: number[] = [];
  const walk = (child: ts.Node) => {
    spans.push(child.kind, child.pos, child.end);
    ts.forEachChild(child, walk, (items) => {
      spans.push(items.pos, items.end);
      items.forEach(walk);
    });
  };
  const declarations = symbol.declarations?.map((node) => {
    const source = node.getSourceFile();
    if (source.fileName === file.fileName && source !== file) throw new Error("another library owns " + symbol.name);
    walk(node);
    return [source.fileName, node.getText(), isDomDeclaration(node)];
  });
  const members = (table?: ts.SymbolTable) =>
    table &&
    [...table].map(([key, member]) => [key, member.flags, member.declarations?.map(({ pos, end }) => [pos, end])]);
  return {
    flags: symbol.flags,
    value: symbol.valueDeclaration?.pos,
    declarations,
    spans,
    members: members(symbol.members),
    exports: members(symbol.exports),
  };
}

for (const platform of ["web", "none"] as const) {
  it(`retains every ${platform} library declaration, member and source span, independent of lookup order`, () => {
    const full = analyze(false, platform);
    const indexed = analyze(true, platform);
    expect(libraryGlobals(full.file)).toBeUndefined();
    expect(libraryGlobals(indexed.file)).toBeDefined();
    expect(isCurrentCompilerLibrarySourceFile(indexed.file)).toBe(true);
    expect(indexed.file.libReferenceDirectives).toEqual(full.file.libReferenceDirectives);
    expect(indexed.file.text).toBe(full.file.text);
    expect(indexed.names.named("NotInEitherLibrary")).toBeUndefined();
    const keys = full.names.all().map((symbol) => symbol.escapedName as string);
    for (const key of [...keys].reverse()) {
      const actual = indexed.names.named(key)!;
      expect(details(actual, indexed.file), key).toEqual(details(full.names.named(key)!, full.file));
      expect(indexed.names.named(key)).toBe(actual);
    }
    const first = indexed.names.named("console");
    if (platform === "none") expect(indexed.names.all().map((symbol) => symbol.escapedName)).toEqual(keys);
    const declarations = libraryGlobals(indexed.file)!.statements();
    expect(declarations.map((node) => node.getText())).toEqual(full.file.statements.map((node) => node.getText()));
    expect(indexed.names.all().map((symbol) => symbol.escapedName)).toEqual(keys);
    expect(libraryGlobals(indexed.file)!.get("console")).toBe(first);
  }, 30_000);
}

it("keeps the complete modified library when a class shadows a type alias", () => {
  const { file } = analyze(true, "none", "class Record {}");
  expect(libraryGlobals(file)).toBeUndefined();
  expect(file.statements.length).toBeGreaterThan(0);
});

it("retains library types and the original diagnostic for a checked TypeScript source", () => {
  const result = analyzeMultiSource(
    { "entry.ts": "const size: number = Math.random().toString();" },
    "entry.ts",
    undefined,
    {
      ...standaloneSourceAnalysis(),
      indexedGlobals: true,
      skipSemanticDiagnostics: "of-javascript",
    },
  );
  expect(result.diagnostics.map(({ code }) => code)).toContain(2322);
  expect(libraryGlobals(result.program.getSourceFile(HOSTLESS_LIB_NAME)!)).toBeUndefined();
});

it("resolves the browser's complete interfaces after reading a single global", () => {
  const { file, names } = analyze(true, "web", "document.title");
  const document = names.named("document")!;
  expect(document.declarations?.some(isDomDeclaration)).toBe(true);
  const index = libraryGlobals(file)!;
  const interfaces = index.statements().filter(ts.isInterfaceDeclaration);
  expect(interfaces.some((node) => node.name.text === "Document")).toBe(true);
  expect(index.get("document")).toBe(document);
});
