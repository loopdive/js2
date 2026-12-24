// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8886) Declares parameters and results the compiler proves to be only numbers (`number-parameters.ts`), as if the source said
 * `: number`. A checker keeps the types it has answered, so the declared program gets a checker of its own.
 * `shared/passed-as-number.ts` finds the arguments such parameters take.
 */
import { ts } from "../ts-api.js";

/** `program` with `declarations`, of its own files, declared as numbers. The files are the same objects. */
export function withDeclaredNumbers(
  program: ts.Program,
  host: ts.CompilerHost,
  declarations: readonly (ts.ParameterDeclaration | ts.FunctionDeclaration)[],
): ts.Program {
  if (declarations.length === 0) return program;
  for (const declaration of declarations) {
    const { end } = ts.isParameter(declaration) ? declaration.name : declaration.parameters;
    const type = ts.setTextRange(ts.factory.createKeywordTypeNode(ts.SyntaxKind.NumberKeyword), { pos: end, end });
    (type as { parent: ts.Node }).parent = declaration;
    (declaration as { type?: ts.TypeNode }).type = type;
  }
  return ts.createProgram(program.getRootFileNames(), program.getCompilerOptions(), {
    ...host,
    getSourceFile: (name) => program.getSourceFile(name),
  });
}
