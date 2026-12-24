// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8886, #9065) Declares parameters and results the compiler proves a type for (`ir/functions/proven-types.ts`), as if
 * the source said `: number`. A checker keeps the types it has answered, so the declared program gets a checker of its
 * own. `shared/passed-as-proven.ts` finds the arguments such parameters take.
 */
import type { ProvenDeclaration, ProvenType } from "../shared/contracts/proven-types.js";
import { ts } from "../ts-api.js";

const KEYWORDS: Readonly<Record<ProvenType, ts.KeywordTypeSyntaxKind>> = {
  number: ts.SyntaxKind.NumberKeyword,
  string: ts.SyntaxKind.StringKeyword,
};

/** `program` with the declarations of its own files typed as `proven`. The files are the same objects. */
export function withDeclaredTypes(
  program: ts.Program,
  host: ts.CompilerHost,
  proven: readonly ProvenDeclaration[],
): ts.Program {
  if (proven.length === 0) return program;
  for (const { declaration, type } of proven) {
    const end = ts.isParameter(declaration) ? declaration.name.end : declaration.parameters.end;
    const keyword = ts.setTextRange(ts.factory.createKeywordTypeNode(KEYWORDS[type]), { pos: end, end });
    (keyword as { parent: ts.Node }).parent = declaration;
    (declaration as { type?: ts.TypeNode }).type = keyword;
  }
  return ts.createProgram(program.getRootFileNames(), program.getCompilerOptions(), {
    ...host,
    getSourceFile: (name) => program.getSourceFile(name),
  });
}
