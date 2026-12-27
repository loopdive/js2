// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10182) The code that can mean something else by any name: `with`, and code that a text gives.
import type ts from "typescript";
import { hasDynamicScope } from "../../../shared/binding-writes.js";
import { isDirectEvalCall } from "../../../shared/body-references-own-this.js";
import { sourceDynamicCodeReferences } from "../../../shared/intrinsic-prototype-writes.js";
import { ts as api } from "../../../ts-api.js";
import { type FunctionNode, isFunction } from "./source-index.js";
import { codeAround } from "./start-up.js";

/** What a file has of it. In a module, only a direct `eval` can reach the names. */
export interface DynamicCode {
  /** Names can mean something else where they stand. */
  readonly hasScope: boolean;
  /** A text can hold code that uses the names of the script. */
  readonly hasTexts: boolean;
}

export const NO_DYNAMIC_CODE: DynamicCode = { hasScope: false, hasTexts: false };

export const dynamicCodeOf = (source: ts.SourceFile, isScript: boolean): DynamicCode => ({
  hasScope: hasDynamicScope(source),
  hasTexts: isScript && sourceDynamicCodeReferences(source).length > 0,
});

/**
 * The functions that all such code of the files stands in; undefined where there is none, or where some runs with a
 * file. An analysis that leaves it out is right if none of them runs in it: the first of them to run would have to be
 * called by code that the analysis has seen.
 */
export function functionsWithDynamicCode(
  sources: Iterable<ts.SourceFile>,
  isScript: boolean,
): readonly FunctionNode[] | undefined {
  const found: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    if (api.isWithStatement(node) || isDirectEvalCall(node)) found.push(node);
    api.forEachChild(node, visit);
  };
  for (const source of sources) {
    const { hasScope, hasTexts } = dynamicCodeOf(source, isScript);
    if (hasScope) visit(source);
    if (hasTexts) found.push(...sourceDynamicCodeReferences(source));
  }
  const around = [...new Set(found.map(codeAround))];
  return around.length > 0 && around.every(isFunction) ? around : undefined;
}
