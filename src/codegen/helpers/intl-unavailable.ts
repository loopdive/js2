// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// intl-unavailable.ts (#6986) — a WasmGC build has no `Intl`.
//
// There is no native Intl beyond the `Intl.ListFormat` source prelude (#6839):
// real locale formatting needs the CLDR/ICU tables, and the host `Intl` (the
// `intl` host accelerator) left main with the JS host mode (#8057). So a
// reference to the global `Intl` is a COMPILE error rather than a module that
// fails at run time.
//
// Which builds have an `Intl` is `hostIntlAvailable` (target-profile.ts); the
// ListFormat prelude reads the same predicate, so where the prelude serves
// `Intl.ListFormat` no global `Intl` reference is left for the check to see.

import { ts, forEachChild } from "../../ts-api.js";
import { hostIntlAvailable, JS_HOST_MODE_BRANCH } from "../../target-profile.js";
import { reportError } from "../context/errors.js";
import type { CodegenContext } from "../context/types.js";

/** Is `id` a value reference (not a declaration name, member name or type position)? */
function isValueReference(id: ts.Identifier): boolean {
  const parent = id.parent;
  if (!parent) return false;
  if (ts.isQualifiedName(parent) || ts.isTypeReferenceNode(parent) || ts.isTypeQueryNode(parent)) return false;
  if ((ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent)) && parent.name === id) return false;
  const named = parent as { name?: ts.Node };
  if (named.name === id && !ts.isShorthandPropertyAssignment(parent)) return false;
  return !ts.isImportSpecifier(parent) && !ts.isExportSpecifier(parent);
}

/** Does `id` resolve to the ambient global `Intl` (lib declarations only, or unresolved)? */
function isGlobalIntl(ctx: CodegenContext, id: ts.Identifier): boolean {
  return ctx.oracle.declarationsOf(id).every((decl) => decl.getSourceFile().isDeclarationFile);
}

function noIntlMessage(ctx: CodegenContext, member: string): string {
  const what = member ? `Intl.${member}` : "Intl";
  return (
    `${what} is not available in --target ${ctx.targetProfile.target}: there is no ICU data in pure Wasm and no ` +
    `host Intl (only Intl.ListFormat has a native implementation). The host's Intl (--host-accelerator intl) ` +
    `needs the JS host mode on branch ${JS_HOST_MODE_BRANCH} (#6986, #8057).`
  );
}

/**
 * (#6986) A build without an `Intl` rejects the first reference to the global
 * `Intl` in each file at compile time. Local bindings called `Intl` (the
 * Temporal provider's own shim, a user `const Intl`) are not the global and pass.
 */
export function rejectIntlWithoutHost(ctx: CodegenContext, sourceFile: ts.SourceFile): void {
  if (hostIntlAvailable(ctx.targetProfile) || !sourceFile.text.includes("Intl")) return;
  let reported = false;
  const visit = (node: ts.Node): void => {
    if (reported) return;
    if (ts.isIdentifier(node) && node.text === "Intl" && isValueReference(node) && isGlobalIntl(ctx, node)) {
      const parent = node.parent;
      const member =
        ts.isPropertyAccessExpression(parent) && parent.expression === node && ts.isIdentifier(parent.name)
          ? parent.name.text
          : "";
      reportError(ctx, node, noIntlMessage(ctx, member));
      reported = true;
      return;
    }
    forEachChild(node, visit);
  };
  for (const stmt of sourceFile.statements) visit(stmt);
}
