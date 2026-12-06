// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * (#7857) Generator selector evidence. A host-free lane has no IR lowering for a sync generator yet (#7850), so its
 * selector refuses the declaration instead of claiming it and failing at build. The JavaScript-environment lane keeps
 * its current behaviour, so its output is unchanged. Generator methods are refused on every lane until the class
 * enabler lands (#7838).
 */
export interface IrGeneratorSelectionOptions {
  readonly refusesGeneratorFunctions?: true;
}

/** The generator selection option, set on host-free lanes only. */
export function generatorSelectionOption(hostFree: boolean): IrGeneratorSelectionOptions {
  return hostFree ? { refusesGeneratorFunctions: true } : {};
}

/**
 * Why the selector refuses a sync generator function, or undefined when it may claim it. (Async generators are
 * refused earlier, with the async functions.) A generator method needs the class enabler (#1370 Phase D, #7838); a
 * sync `function*` is refused on host-free lanes.
 */
export function generatorSelectionRefusal(
  isMethod: boolean,
  options: IrGeneratorSelectionOptions | undefined,
): "deferred-feature" | "generator-function" | undefined {
  if (isMethod) return "deferred-feature";
  return options?.refusesGeneratorFunctions ? "generator-function" : undefined;
}
