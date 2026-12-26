// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9782) The flow over all modules of a compiled program, run once for everything that asks: the types of its JavaScript
 * files (`functions/found-types.ts`) and the layouts of its objects (`classes/sealed-program.ts`).
 */
import type ts from "typescript";
import type { ModuleExports } from "../../modules/module-export-resolution.js";
import { type Assumptions, type KnownTypes, knownTypesWhile } from "./known-types.js";
import type { ProgramFlow } from "./program-flow.js";
import { type ProgramOrder, programModules } from "./program-modules.js";

/**
 * (#9445) Octane's programs take up to 6,000 calls and Acorn 31,000; a package that keeps every built-in in a table takes
 * millions, as each of them may be the setter that a store runs.
 */
const MOST_CALLS = 200_000;

interface WholeProgram extends ProgramOrder, Pick<Assumptions, "guardsKeys" | "suppliedGlobals"> {}

/** The last flow of each entry, with the program it holds for. */
const flows = new WeakMap<ts.SourceFile, { readonly program: WholeProgram; readonly types: KnownTypes | undefined }>();

const isSame = (one: WholeProgram, other: WholeProgram): boolean =>
  one.isScript === other.isScript &&
  !one.guardsKeys === !other.guardsKeys &&
  isSameList(one.sources, other.sources) &&
  isSameList(one.suppliedGlobals ?? [], other.suppliedGlobals ?? []);

const isSameList = (one: readonly unknown[], other: readonly unknown[]): boolean =>
  one.length === other.length && one.every((item, index) => item === other[index]);

/**
 * What is known of `program`; undefined where its modules cannot be taken together, the analysis takes too long, or
 * `isUseful` denies it (`knownTypesWhile`).
 */
export function programTypes(
  program: WholeProgram,
  checker: ts.TypeChecker,
  exports: ModuleExports,
  isUseful: (flow: ProgramFlow, hasRunFromOutside: boolean) => boolean = () => true,
): KnownTypes | undefined {
  const { entry, isScript, guardsKeys, suppliedGlobals } = program;
  const last = flows.get(entry);
  if (last && isSame(last.program, program)) return last.types;
  const modules = programModules(program, checker, exports);
  const assumptions = { isCompiled: true, isScript, modules, guardsKeys, suppliedGlobals, mostCalls: MOST_CALLS };
  const types = modules && knownTypesWhile(isUseful, entry, checker, assumptions);
  flows.set(entry, { program, types });
  return types;
}
