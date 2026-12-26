// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8213) The global functions (`parseInt`, `eval`, …) as values: properties the realm seeds on its global object. */
import { exactGlobalEvalCall } from "../../eval-call-shape.js";
import { GLOBAL_FUNCTION_IDS } from "../../runtime/contracts/native-realm-catalog.js";
import { identifierValueSymbol, isNonReferenceName, outermostParenthesized } from "../../shared/binding-writes.js";
import { scriptGlobalDeclarations } from "../../shared/eval-declaration-names.js";
import { isModuleSourceFile } from "../../shared/is-strict-function.js";
import { enclosingWithStatements } from "../../shared/var-declaration-lists.js";
import { ts } from "../../ts-api.js";
import { ownSources } from "../realm-library/program-parts.js";
import { scriptGlobalLexicalNames } from "../../shared/script-lexical-names.js";
import { mayWriteGlobalKey, replacesGlobalFunction } from "./builtin-global-binding.js";

/**
 * A candidate global function value. Direct calls, including parenthesized eval, and an exact `(0, eval)(source)` have
 * their own lowering (#8042): read as a value, a call the literal path does not serve would trap instead of refusing.
 * A name under a `with` is a value also as a callee: the object may hold another function, and only a call that does
 * reach the realm's own, which the realm cannot call through a value, ends the program.
 */
export function isGlobalFunctionValueSite(expr: ts.Identifier): boolean {
  if (!GLOBAL_FUNCTION_IDS.has(expr.text)) return false;
  const site = outermostParenthesized(expr);
  if (ts.isCallExpression(site.parent) && site.parent.expression === site) return isUnderWithObject(expr);
  const call = ts.isBinaryExpression(site.parent) ? outermostParenthesized(site.parent).parent : undefined;
  return !call || !ts.isCallExpression(call) || exactGlobalEvalCall(call)?.evalIdentifier !== expr;
}

/** Whether a `with` body holds `node`, also through functions, unlike `isInWithBody`. */
const isUnderWithObject = (node: ts.Node): boolean => enclosingWithStatements(node).length > 0;

/** The global functions whose property and bare name could disagree (`IrModuleInitPlan.globalNames`). */
export interface DetachedGlobalFunctions {
  /** A source declares the name at its top level, whose value the property would not hold: an access of it aborts. */
  readonly unseeded: readonly string[];
  /**
   * A call that spells the name keeps the built-in's own plan although code may write or delete the property: that write
   * aborts. A direct call of `eval` checks this at its own site (`eval/literal-dynamic-code.ts`).
   */
  readonly pinned: readonly string[];
  /** (#9812) A write or `delete` names the function: a use of the name asks the property, which may be gone. */
  readonly replaced: readonly string[];
}

export function detachedGlobalFunctions(
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
  closedSites: ReadonlySet<ts.Node>,
): DetachedGlobalFunctions {
  const called = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && GLOBAL_FUNCTION_IDS.has(node.text) && node.text !== "eval")
      if (!isNonReferenceName(node) && !isGlobalFunctionValueSite(node)) called.add(node.text);
    ts.forEachChild(node, visit);
  };
  // A realm library's call means the built-in whatever the program writes, so it asks for nothing here.
  ownSources(sourceFiles).forEach(visit);
  // (#9567) No property holds a module's own names, a realm library's included.
  const scripts = sourceFiles.filter((file) => !isModuleSourceFile(file));
  const declared = new Set(scripts.flatMap((file) => scriptGlobalDeclarations(file).names));
  const names = [...GLOBAL_FUNCTION_IDS.keys()];
  const replaced = names.filter((name) => replacesGlobalFunction(checker, sourceFiles, name));
  return {
    replaced,
    unseeded: names.filter((name) => declared.has(name)),
    pinned: names.filter(
      (name) =>
        !declared.has(name) &&
        called.has(name) &&
        !replaced.includes(name) &&
        mayWriteGlobalKey(checker, sourceFiles, name, closedSites),
    ),
  };
}

/**
 * Whether a bare name is a global function's property wherever the program has it: the realm seeds the property, no call
 * keeps the built-in's own plan beside a write of it, and no scope of the program hides it. A direct `eval` checks the
 * property at its own site, or is refused or aborts there.
 */
export function liveGlobalFunctionNames(
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
): (name: ts.Identifier) => boolean {
  const { unseeded, pinned } = detachedGlobalFunctions(checker, sourceFiles, new Set());
  const detached = new Set([...unseeded, ...pinned]);
  // The checker resolves a script's own `let parseInt` to the library's function.
  const hidden = new Set(sourceFiles.flatMap(scriptGlobalLexicalNames).map(({ text }) => text));
  return (name) =>
    GLOBAL_FUNCTION_IDS.has(name.text) &&
    !detached.has(name.text) &&
    !hidden.has(name.text) &&
    identifierValueSymbol(checker, name)?.declarations?.every((d) => d.getSourceFile().isDeclarationFile) === true;
}
