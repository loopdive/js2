// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8844) `import(specifier, options?)` (§13.3.10) on the Prepared lane: the operands are evaluated, and one helper
 * (`IR_DYN_IMPORT`) makes the promise of the answer of a loader. The loader is a closure over nothing: it picks the
 * module by the specifier's text, runs its module-init, which evaluates it once (`module-evaluation.ts`), and answers
 * its namespace object. What it throws, the module's own error or that no module has the name, rejects the promise.
 */
import { IR_DYN_IMPORT, IR_DYN_IMPORTED_PATH } from "../../shared/contracts/dynamic-import-helper.js";
import { ts } from "../../ts-api.js";
import type { ModuleBindingGlobal } from "../ast-lowering-plans.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import { throwRealmError } from "../functions/function-object-lowering.js";
import { liftFunction, type LiftedFunctionHost } from "../functions/lifted-helper-function.js";
import { irDynamic, type IrClosureSignature, type IrFuncRef, type IrValueId } from "../nodes.js";
import { isImportCall, type LoadError } from "./dynamic-imports.js";

const DYNAMIC = irDynamic();
const LOADER: IrClosureSignature = Object.freeze({ params: [DYNAMIC], returnType: DYNAMIC });

/** What one specifier loads: the module's init and its namespace object's home, or the error that loading it throws. */
export type LoadedModule = { readonly init: IrFuncRef; readonly namespace: ModuleBindingGlobal } | LoadError;

export interface DynamicImportSite {
  /** What a computed specifier is resolved against; none for a literal one, whose `targets` are its module, or none. */
  readonly directory?: string;
  readonly targets: readonly { readonly specifier: string; readonly loads: LoadedModule }[];
}

/** The resolver's answer this lowering reads (`IrFromAstResolver` extends it). */
export interface DynamicImportResolver {
  /** What this `import()` may load, on the Prepared lane. */
  dynamicImportSite?(call: ts.CallExpression): DynamicImportSite | undefined;
}

export interface DynamicImportHost extends LiftedFunctionHost {
  readonly builder: IrFunctionBuilder;
  readonly resolver?: DynamicImportResolver;
}

/** `expr`'s promise where it is an `import()`; `lowerOperand` answers an operand as a dynamic value. */
export function lowerDynamicImport(
  expr: ts.CallExpression,
  cx: DynamicImportHost,
  lowerOperand: (operand: ts.Expression) => IrValueId,
): IrValueId | undefined {
  const site = isImportCall(expr) ? cx.resolver?.dynamicImportSite?.(expr) : undefined;
  if (!site) return undefined;
  const { builder } = cx;
  const operands = expr.arguments.map(lowerOperand);
  const fill = (loader: IrFunctionBuilder, [name]: readonly IrValueId[]) => [emitLoader(loader, site, name!)];
  const lifted = liftFunction(cx, "import__load", [["specifier", DYNAMIC]], [DYNAMIC], fill, LOADER);
  const closure = builder.emitCallablePack(builder.emitClosureNew(lifted, LOADER, [], []), LOADER);
  const loader = builder.emitBox(builder.emitCoerceToExternref(closure), DYNAMIC);
  return builder.emitCall(irRuntimeFuncRef(IR_DYN_IMPORT), [loader, ...operands], DYNAMIC)!;
}

/** The namespace object of the module `name` names, evaluated. */
function emitLoader(builder: IrFunctionBuilder, { directory, targets }: DynamicImportSite, name: IrValueId): IrValueId {
  const text = (value: string): IrValueId => builder.emitBox(builder.emitStringConst(value), DYNAMIC);
  const load = ({ specifier, loads }: DynamicImportSite["targets"][number]): IrValueId => {
    if ("throws" in loads)
      return throwRealmError(loads.throws, `Cannot load '${specifier}': ${loads.message}`, builder);
    builder.emitCall(loads.init, [], null);
    return builder.emitGlobalGet(loads.namespace.globalRef, DYNAMIC);
  };
  const notFound = (): IrValueId => throwRealmError("%Error%", "Cannot find module", builder);
  if (directory === undefined) return targets[0] ? load(targets[0]) : notFound();
  const path = builder.emitCall(irRuntimeFuncRef(IR_DYN_IMPORTED_PATH), [name, text(directory)], DYNAMIC)!;
  return targets.reduceRight<() => IrValueId>(
    (otherwise, target) => () => {
      const named = builder.emitDynEq(path, text(target.specifier), { loose: false, negate: false });
      return builder.emitIfElseValue(named, () => load(target), otherwise, DYNAMIC);
    },
    notFound,
  )();
}
