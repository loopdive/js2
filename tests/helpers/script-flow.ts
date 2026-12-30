// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { type Assumptions, knownTypes } from "../../src/ir/analysis/object-flow/known-types.js";
import { ts } from "../../src/ts-api.js";

const FILE = "/program.js";
const OPTIONS: ts.CompilerOptions = { allowJs: true, noLib: true, noResolve: true, target: ts.ScriptTarget.Latest };

/** What the flow over the program `text` knows, and its last expression. */
export function flowOver(text: string, assumptions: Assumptions = {}) {
  const source = ts.createSourceFile(FILE, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const host: ts.CompilerHost = {
    ...ts.createCompilerHost(OPTIONS),
    fileExists: (name) => name === FILE,
    getSourceFile: (name) => (name === FILE ? source : undefined),
  };
  const checker = ts.createProgram([FILE], OPTIONS, host).getTypeChecker();
  const { expression } = source.statements.at(-1) as ts.ExpressionStatement;
  return { known: knownTypes(source, checker, { isCompiled: true, ...assumptions }), last: expression };
}
