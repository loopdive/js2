// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 O3) The code strictness the compiler hands the Prepared source producer (`IrProgramSourceInput`): the
 * answer the ordinary pipeline's `irFunctionCodeStrictness` gives (ECMA-262 §11.2.2), so both pipelines lower a
 * unit under one rule. A source file stands for its script or module code, and (#7471) any other node for the code
 * that encloses it.
 */
import type { ts } from "../ts-api.js";
import type { CompileOptions } from "../index.js";
import { isStrictContext } from "../shared/is-strict-function.js";
import { exportCarrierProjection } from "../ir/source-dynamic-contracts.js";

/** `inferModuleStrictArguments` is the compile option: whether a top-level `import`/`export` makes code strict. */
export function preparedCodeStrictness(inferModuleStrictArguments: boolean | undefined): (node: ts.Node) => boolean {
  return (node) => isStrictContext(node, inferModuleStrictArguments);
}

/** The entry's explicit source goal; undefined when the options leave it to the source. */
export function preparedEntrySourceGoal({
  scriptGoal,
  inferModuleStrictArguments,
}: Pick<CompileOptions, "scriptGoal" | "inferModuleStrictArguments">): "script" | "module" | undefined {
  if (scriptGoal === true || inferModuleStrictArguments === false) return "script";
  return inferModuleStrictArguments === true ? "module" : undefined;
}

/**
 * An explicit entry goal and code strictness are separate: a strict Script still has a global `this`. (#7829) The
 * carrier-export projection of the options on `lane` (`exportCarrierProjection`), which the presentation checks.
 */
export function preparedSourceOptions(
  {
    scriptGoal,
    inferModuleStrictArguments,
    wit,
  }: Pick<CompileOptions, "scriptGoal" | "inferModuleStrictArguments" | "wit">,
  lane: Parameters<typeof exportCarrierProjection>[0],
) {
  const entrySourceGoal = preparedEntrySourceGoal({ scriptGoal, inferModuleStrictArguments });
  const exportCarriers = exportCarrierProjection(lane, wit);
  return {
    entrySourceGoal,
    codeStrictness: preparedCodeStrictness(inferModuleStrictArguments),
    ...(exportCarriers ? { exportCarrierProjection: exportCarriers } : {}),
  };
}
