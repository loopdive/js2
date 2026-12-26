// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 O3) The code strictness the compiler hands the Prepared source producer (`IrProgramSourceInput`): the
 * source answer for the actual entry goal (ECMA-262 §11.2.2). A source file stands for its script or module code, and (#7471) any other node for the code
 * that encloses it.
 */
import { ts } from "../ts-api.js";
import type { CompileOptions } from "../index.js";
import { isReceiverBindingFunction } from "../shared/body-references-own-this.js";
import { isModuleSourceFile } from "../shared/is-strict-function.js";
import { evalBodyHasUseStrictDirective } from "../shared/use-strict-directive.js";
import { isLibrarySource } from "../ir/realm-library/program-parts.js";
import { exportCarrierProjection } from "../ir/dynamic/source-dynamic-contracts.js";
import { isRealmCode } from "../ir/realm/realm-code.js";

/**
 * `inferModuleStrictArguments` is the compile option: whether a top-level `import`/`export` makes code strict. It states
 * the goal of `entry`: (#8894) a module that a Script imports is strict.
 */
export function preparedCodeStrictness(
  inferModuleStrictArguments: boolean | undefined,
  entry?: ts.SourceFile,
): (node: ts.Node) => boolean {
  // Strictness is inherited through every enclosing function, including block-bodied arrows.
  // Only consecutive StringLiteral expression statements form a directive prologue.
  return (node) => {
    for (let scope: ts.Node | undefined = node; scope; scope = scope.parent) {
      if (ts.isClassDeclaration(scope) || ts.isClassExpression(scope)) return true;
      // (#9218) A text given to another realm is code of its own, whatever the Script it is written into.
      if (isRealmCode(scope)) return false;
      if (ts.isSourceFile(scope))
        return (
          isLibrarySource(scope) ||
          evalBodyHasUseStrictDirective(scope.statements) ||
          ((inferModuleStrictArguments !== false || scope !== entry) && isModuleSourceFile(scope))
        );
      if (
        (ts.isArrowFunction(scope) || isReceiverBindingFunction(scope)) &&
        scope.body &&
        ts.isBlock(scope.body) &&
        evalBodyHasUseStrictDirective(scope.body.statements)
      )
        return true;
    }
    return false;
  };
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
    omitFunctionSource,
    guardKeys,
    freezeBuiltIns,
    prefer,
  }: Pick<
    CompileOptions,
    | "scriptGoal"
    | "inferModuleStrictArguments"
    | "wit"
    | "omitFunctionSource"
    | "guardKeys"
    | "freezeBuiltIns"
    | "prefer"
  >,
  lane: Parameters<typeof exportCarrierProjection>[0],
  entry?: ts.SourceFile,
) {
  const entrySourceGoal = preparedEntrySourceGoal({ scriptGoal, inferModuleStrictArguments });
  const exportCarriers = exportCarrierProjection(lane, wit);
  return {
    entrySourceGoal,
    codeStrictness: preparedCodeStrictness(inferModuleStrictArguments, entry),
    omitsFunctionSource: omitFunctionSource === true,
    guardsKeys: Boolean(guardKeys),
    freezesBuiltIns: Boolean(freezeBuiltIns),
    prefer,
    ...(exportCarriers ? { exportCarrierProjection: exportCarriers } : {}),
  };
}
