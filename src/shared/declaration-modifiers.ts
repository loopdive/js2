// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Pure syntactic predicates over a declaration's own modifiers, shared by the codegen front end
// (`codegen/ast-modifiers.ts` re-exports `hasExportModifier`), the module-init plan, (#7842) the Prepared path's class
// exports and the IR's syntax predicates.

import { ts } from "../ts-api.js";

/** Whether `node` carries the modifier `kind` itself (not one combined from its parents). */
export function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  return ts.canHaveModifiers(node) && (ts.getModifiers(node)?.some((modifier) => modifier.kind === kind) ?? false);
}

export function hasExportModifier(node: ts.Node): boolean {
  return hasModifier(node, ts.SyntaxKind.ExportKeyword);
}

export function hasDefaultModifier(node: ts.Node): boolean {
  return hasModifier(node, ts.SyntaxKind.DefaultKeyword);
}
