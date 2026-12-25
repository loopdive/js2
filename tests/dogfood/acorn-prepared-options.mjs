// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// How the pinned Acorn is compiled through required Prepared Standalone, for the corpus and for the speed guard.

/** @param {"wasmgc" | "linear"} backend */
export const acornPreparedOptions = (backend) => ({
  backend,
  target: backend === "linear" ? "linear" : "standalone",
  deferTopLevelInit: true,
  optimize: false,
  sourceMap: false,
  allowJs: true,
  skipSemanticDiagnostics: true,
  wholeProgram: { kind: "prepared-program-required", version: 1 },
});

/** The driver export that parses the text loaded through acorn-runtime-input.mjs. It returns the statement count. */
export const parseSelfExport = (options) => `export function parseSelf(): number {
  var text = runtimeInputBuffer.source;
  var ast = parse(text, ${JSON.stringify(options)});
  if (ast.type !== "Program" || ast.end !== text.length) return -1;
  return +ast.body.length;
}`;
