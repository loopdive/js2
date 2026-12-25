// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8894) The helper symbols of `import()` on the Prepared path (`modules/import-call-lowering.ts`). Each names one
 * source of the program by its place in the inventory: `importCallHelper(n, phase)(specifier, options)` answers the
 * promise of an `import()` of that phase the source holds; `evaluateModuleHelper(n)()` runs that module's initializer
 * once; (#9336) `evaluatedNamespaceHelper(n)()` does so and answers the module's namespace object.
 */
/** (#9323) `import()`, `import.defer()`, `import.source()` and (#9336) the `import.evaluate()` of `deferred-modules.ts`. */
export type ImportPhase = "evaluation" | "defer" | "source" | "evaluate";

const IMPORT_CALL = "__ir_dyn_import:";
const EVALUATE_MODULE = "__ir_evaluate_module:";
const EVALUATED_NAMESPACE = "__ir_evaluated_namespace:";

export const importCallHelper = (source: number, phase: ImportPhase): string => `${IMPORT_CALL}${source}:${phase}`;
export const evaluateModuleHelper = (source: number): string => `${EVALUATE_MODULE}${source}`;
export const evaluatedNamespaceHelper = (source: number): string => `${EVALUATED_NAMESPACE}${source}`;

/** What a symbol made by one of those above names. */
export function dynamicImportHelper(
  symbol: string,
):
  | { readonly kind: "import"; readonly source: number; readonly phase: ImportPhase }
  | { readonly kind: "evaluate" | "namespace"; readonly source: number }
  | undefined {
  if (symbol.startsWith(IMPORT_CALL)) {
    const [source, phase] = symbol.slice(IMPORT_CALL.length).split(":");
    return { kind: "import", source: Number(source), phase: phase as ImportPhase };
  }
  if (symbol.startsWith(EVALUATE_MODULE))
    return { kind: "evaluate", source: Number(symbol.slice(EVALUATE_MODULE.length)) };
  if (symbol.startsWith(EVALUATED_NAMESPACE))
    return { kind: "namespace", source: Number(symbol.slice(EVALUATED_NAMESPACE.length)) };
  return undefined;
}
