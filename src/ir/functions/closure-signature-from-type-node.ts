// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../ts-api.js";
import type { IrClosureSignature, IrType } from "../nodes.js";

/**
 * #2859 — build an `IrClosureSignature` from an explicit function-type
 * annotation (`(a: number, b: string) => number`), or return `null` when the
 * annotation is outside the expressible surface. The primitive mapping MUST
 * stay identical to `typeNodeToIr` in `from-ast.ts` (number→f64, boolean→i32,
 * string→string): a closure-literal argument's signature is built there, and
 * `lowerClosureCall` / `irTypeEquals` compare the two structurally — any
 * divergence would reject valid calls at lowering time (post-claim demotion).
 *
 * Out-of-surface shapes (→ null, so the selector keeps the honest
 * `param-type-not-resolvable` rejection): non-primitive param/return types,
 * rest/optional/default params, and type parameters. Void returns are a
 * canonical zero-result closure signature; value-position calls still reject.
 */
export function primitiveClosureTypeFromTypeNode(node: ts.TypeNode | undefined): IrType | null {
  if (!node) return null;
  if (node.kind === ts.SyntaxKind.NumberKeyword) return { kind: "val", val: { kind: "f64" } };
  if (node.kind === ts.SyntaxKind.BooleanKeyword) return { kind: "val", val: { kind: "i32" } };
  if (node.kind === ts.SyntaxKind.StringKeyword) return { kind: "string" };
  return null;
}

export function irClosureSignatureFromFunctionTypeNode(node: ts.FunctionTypeNode): IrClosureSignature | null {
  if (node.typeParameters && node.typeParameters.length > 0) return null;
  const params: IrType[] = [];
  for (const p of node.parameters) {
    if (p.questionToken || p.dotDotDotToken || p.initializer) return null;
    const ir = primitiveClosureTypeFromTypeNode(p.type);
    if (!ir) return null;
    params.push(ir);
  }
  const returnType = node.type.kind === ts.SyntaxKind.VoidKeyword ? null : primitiveClosureTypeFromTypeNode(node.type);
  if (returnType === null && node.type.kind !== ts.SyntaxKind.VoidKeyword) return null;
  return { params, returnType };
}
