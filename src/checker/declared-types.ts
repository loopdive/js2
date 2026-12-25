// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8886, #9065) Declares parameters and results the compiler proves a type for (`ir/functions/proven-types.ts`), as if
 * the source said `: number`. A checker keeps the types it has answered, so the declared program gets a checker of its
 * own. `shared/passed-as-proven.ts` finds the arguments such parameters take.
 */
import type { ProvenDeclaration, ProvenType } from "../shared/proven-types.js";
import { ts } from "../ts-api.js";

const KEYWORDS: Readonly<Record<Extract<ProvenType, string>, ts.KeywordTypeSyntaxKind>> = {
  any: ts.SyntaxKind.AnyKeyword,
  number: ts.SyntaxKind.NumberKeyword,
  string: ts.SyntaxKind.StringKeyword,
};

/** The type's node behind `end`, where it has no text. */
function typeNodeAt(type: ProvenType, end: number, parent: ts.Node): ts.TypeNode {
  const node =
    typeof type === "string"
      ? ts.factory.createKeywordTypeNode(KEYWORDS[type])
      : ts.factory.createTypeReferenceNode(type.typedArray);
  // The checker takes a name without text for a missing one.
  if (ts.isTypeReferenceNode(node)) placed(node.typeName, node, end - 1, end);
  return placed(node, parent, end, end);
}

function placed<T extends ts.Node>(node: T, parent: ts.Node, pos: number, end: number): T {
  (node as { parent: ts.Node }).parent = parent;
  return ts.setTextRange(node, { pos, end });
}

/** `program` with the declarations of its own files typed as `proven`. The files are the same objects. */
export function withDeclaredTypes(
  program: ts.Program,
  host: ts.CompilerHost,
  proven: readonly ProvenDeclaration[],
): ts.Program {
  if (proven.length === 0) return program;
  for (const { declaration, type } of proven) {
    const end = ts.isParameter(declaration) ? declaration.name.end : declaration.parameters.end;
    (declaration as { type?: ts.TypeNode }).type = typeNodeAt(type, end, declaration);
  }
  return ts.createProgram(program.getRootFileNames(), program.getCompilerOptions(), {
    ...host,
    getSourceFile: (name) => program.getSourceFile(name),
  });
}
