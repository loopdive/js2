// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8894) The helper symbols of `import()` on the Prepared path (`modules/import-call-lowering.ts`). Each names one
 * source of the program by its place in the inventory: `importCallHelper(n)(specifier, options)` answers the promise of
 * an `import()` that source holds, and `evaluateModuleHelper(n)()` runs that module's initializer once.
 */
const IMPORT_CALL = "__ir_dyn_import:";
const EVALUATE_MODULE = "__ir_evaluate_module:";

export const importCallHelper = (source: number): string => `${IMPORT_CALL}${source}`;
export const evaluateModuleHelper = (source: number): string => `${EVALUATE_MODULE}${source}`;

/** What a symbol made by one of the two above names. */
export function dynamicImportHelper(
  symbol: string,
): { readonly kind: "import" | "evaluate"; readonly source: number } | undefined {
  if (symbol.startsWith(IMPORT_CALL)) return { kind: "import", source: Number(symbol.slice(IMPORT_CALL.length)) };
  if (symbol.startsWith(EVALUATE_MODULE))
    return { kind: "evaluate", source: Number(symbol.slice(EVALUATE_MODULE.length)) };
  return undefined;
}
