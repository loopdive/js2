// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { ts } from "../ts-api.js";

/**
 * (#7857) Generator selector evidence. A host-free lane has no IR lowering for a sync generator yet (#7850), so its
 * selector refuses the declaration instead of claiming it and failing at build. The JavaScript-environment lane keeps
 * its current behaviour, so its output is unchanged.
 */
export interface IrGeneratorSelectionOptions {
  readonly refusesGeneratorFunctions?: true;
}

/** The generator selection option, set on host-free lanes only. */
export function generatorSelectionOption(hostFree: boolean): IrGeneratorSelectionOptions {
  return hostFree ? { refusesGeneratorFunctions: true } : {};
}

/**
 * Why the selector refuses a generator function, or undefined when it may claim it. Async generators and generator
 * methods are refused everywhere: a method needs the class enabler (#1370 Phase D, #7838). A sync `function*` is
 * refused on host-free lanes.
 */
export function generatorSelectionRefusal(
  fn: { readonly modifiers?: ts.NodeArray<ts.ModifierLike> },
  isMethod: boolean,
  options: IrGeneratorSelectionOptions | undefined,
): "async-generator" | "deferred-feature" | "generator-function" | undefined {
  if (fn.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword)) return "async-generator";
  if (isMethod) return "deferred-feature";
  return options?.refusesGeneratorFunctions ? "generator-function" : undefined;
}
