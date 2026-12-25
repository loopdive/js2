// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import ts from "typescript";

const printer = ts.createPrinter({ removeComments: true });

/** The declaration file without its comments. One with `/// <reference>` lines, which mean something, stays as it is. */
export function withoutComments(path, text) {
  const { referencedFiles, typeReferenceDirectives } = ts.preProcessFile(text, false, false);
  if (referencedFiles.length + typeReferenceDirectives.length > 0) return text;
  return printer.printFile(ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true));
}
