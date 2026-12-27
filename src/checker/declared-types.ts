// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8886, #9065) Declares parameters and results the compiler proves a type for (`ir/functions/proven-types.ts`), as if
 * the source said `: number`. A checker keeps the types it has answered, so the declared program gets a checker of its
 * own. `shared/passed-as-proven.ts` finds the arguments such parameters take.
 */
import type { ProvenDeclaration, ProvenType } from "../shared/proven-types.js";
import { ts } from "../ts-api.js";
import { sourceProgram, type SourceProgram } from "./source-program.js";

const { createArrayTypeNode, createKeywordTypeNode, createTypeReferenceNode } = ts.factory;
const NODES: Readonly<Record<Extract<ProvenType, string>, () => ts.TypeNode>> = {
  any: () => createKeywordTypeNode(ts.SyntaxKind.AnyKeyword),
  number: () => createKeywordTypeNode(ts.SyntaxKind.NumberKeyword),
  string: () => createKeywordTypeNode(ts.SyntaxKind.StringKeyword),
  "number[]": () => createArrayTypeNode(NODES.number()),
};

/** The type's node behind `end`, where it has no text. */
function typeNodeAt(type: ProvenType, end: number, parent: ts.Node): ts.TypeNode {
  const node = typeof type === "string" ? NODES[type]() : createTypeReferenceNode(type.typedArray);
  // The checker takes a name without text for a missing one.
  if (ts.isTypeReferenceNode(node)) placed(node.typeName, node, end - 1, end);
  if (ts.isArrayTypeNode(node)) placed(node.elementType, node, end, end);
  return placed(node, parent, end, end);
}

function placed<T extends ts.Node>(node: T, parent: ts.Node, pos: number, end: number): T {
  (node as { parent: ts.Node }).parent = parent;
  return ts.setTextRange(node, { pos, end });
}

/** `program` with the declarations of its own files typed as `proven`. The files are the same objects. */
export function withDeclaredTypes(
  program: SourceProgram,
  host: ts.CompilerHost,
  proven: readonly ProvenDeclaration[],
): SourceProgram {
  if (proven.length === 0) return program;
  for (const { declaration, type } of proven) {
    const end = ts.isParameter(declaration) ? declaration.name.end : declaration.parameters.end;
    (declaration as { type?: ts.TypeNode }).type = typeNodeAt(type, end, declaration);
  }
  return sourceProgram(program.getRootFileNames(), program.getCompilerOptions(), {
    ...host,
    getSourceFile: (name) => program.getSourceFile(name),
  });
}
