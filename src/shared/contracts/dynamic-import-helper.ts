// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The helper symbols of module evaluation on the Prepared path. Each names one source `n` of the program by its place in
 * the inventory. (#8894, `modules/import-call-lowering.ts`)
 *
 * - `import`: `(specifier, options)` answers the promise of an `import()` of one phase that source holds.
 * - `evaluate`: `()` runs that module's initializer once.
 * - `namespace`: (#9336) `()` does so, if startup does not, and answers the module's namespace object.
 *
 * (#9209, `modules/async-module-evaluation.ts`) In a program where a module that others import awaits:
 *
 * - `evaluateGraph`: `()` starts that module and those it needs, and answers the promise of its evaluation.
 * - `start`: `()` starts that module alone, unless it has started.
 * - `resume`: `()` runs the started module if nothing it waits for is left.
 * - `watch`: `(promise)` completes the module once `promise`, that of its body, settles.
 * - `advance`: `()` resumes every module that waits, and `started`: `()` counts the started ones, whatever the source.
 */
/** (#9323) `import()`, `import.defer()`, `import.source()` and (#9336) the `import.evaluate()` of `deferred-modules.ts`. */
export type ImportPhase = "evaluation" | "defer" | "source" | "evaluate";

const IMPORT_CALL = "__ir_dyn_import:";
const PREFIXES = Object.freeze({
  evaluate: "__ir_evaluate_module:",
  namespace: "__ir_evaluated_namespace:",
  evaluateGraph: "__ir_evaluate_graph:",
  start: "__ir_start_module:",
  resume: "__ir_resume_module:",
  watch: "__ir_watch_module:",
  advance: "__ir_advance_modules:",
  started: "__ir_started_modules:",
} as const);

export type ModuleHelperKind = keyof typeof PREFIXES;

export const importCallHelper = (source: number, phase: ImportPhase): string => `${IMPORT_CALL}${source}:${phase}`;
export const moduleHelper = (kind: ModuleHelperKind, source: number): string => `${PREFIXES[kind]}${source}`;

/** What a symbol {@link importCallHelper} or {@link moduleHelper} made names. */
export function moduleHelperOf(
  symbol: string,
):
  | { readonly kind: "import"; readonly source: number; readonly phase: ImportPhase }
  | { readonly kind: ModuleHelperKind; readonly source: number }
  | undefined {
  if (symbol.startsWith(IMPORT_CALL)) {
    const [source, phase] = symbol.slice(IMPORT_CALL.length).split(":");
    return { kind: "import", source: Number(source), phase: phase as ImportPhase };
  }
  for (const [kind, prefix] of Object.entries(PREFIXES))
    if (symbol.startsWith(prefix))
      return { kind: kind as ModuleHelperKind, source: Number(symbol.slice(prefix.length)) };
  return undefined;
}
