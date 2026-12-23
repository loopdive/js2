// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { isBindingSiteName, isNonReferenceName, occurrenceIsWriteTarget } from "../../shared/binding-writes.js";
import { isValuelessGlobalVar, type RepeatedGlobals } from "../../shared/var-declaration-lists.js";
import { ts } from "../../ts-api.js";
import { resolvesInFunctionVarEnvironment } from "../analysis/ast-scope.js";
import { realmOwnsGlobal } from "../program/builtin-prototype-keys.js";
import { mayIntroduceGlobal } from "./builtin-global-binding.js";

/**
 * (#7672) The `var X;` declarators of `script` that repeat a global `X` the standalone realm holds and make no binding:
 * CreateGlobalVarBinding (§9.1.1.4.17) creates no property where the global object has one, and a declarator without an
 * initializer stores nothing when it runs. A name another declaration binds in the global scope of `sources`, or a
 * write of the global stores into, is left out: its `var` is where the program's value lives.
 */
export function valuelessGlobalVars(script: ts.SourceFile, sources: readonly ts.SourceFile[]): RepeatedGlobals {
  const repeated = new Map<ts.Node, string>();
  const replaced = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && realmOwnsGlobal(node.text)) {
      if (repeatsGlobal(node.parent, script)) repeated.set(node.parent, node.text);
      else if (isBindingSiteName(node) ? mayIntroduceGlobal(node) : writesGlobal(node)) replaced.add(node.text);
    }
    ts.forEachChild(node, visit);
  };
  sources.forEach(visit);
  for (const [declaration, name] of repeated) if (replaced.has(name)) repeated.delete(declaration);
  return repeated;
}

const writesGlobal = (node: ts.Identifier): boolean =>
  !isNonReferenceName(node) && occurrenceIsWriteTarget(node, false) && !resolvesInFunctionVarEnvironment(node);

/** `node` is the `X` of a `var X;` in `script`'s global scope: no loop head, whose loop writes `X`. */
const repeatsGlobal = (node: ts.Node, script: ts.SourceFile): boolean =>
  isValuelessGlobalVar(node) &&
  node.type === undefined &&
  node.getSourceFile() === script &&
  !ts.isForInStatement(node.parent.parent) &&
  !ts.isForOfStatement(node.parent.parent);
