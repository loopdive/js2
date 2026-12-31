// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8162) Module namespace objects (§10.4.6) on the Prepared path. A module whose namespace some code reads as a value
 * (`Object.keys(ns)`, `ns[k]`, `ns.x = 1`) has one: a null-prototype object that a module-init makes before its first
 * statement (`instantiatingUnit`) and keeps in the module's `*namespace*` home, with one entry per export, sorted, that reads the export's
 * home (`js.object.bind-export`), and `@@toStringTag`. A member read that names an export reads that home directly
 * (`ModuleExports.namespaceMember`).
 */
import { DESCRIPTOR_WORD } from "../../shared/contracts/descriptor-word.js";
import { WELL_KNOWN_SYMBOL_IDS } from "../../runtime/contracts/well-known-symbols.js";
import { ts } from "../../ts-api.js";
import type { ModuleBindingGlobal } from "../ast-lowering-plans.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import { boxIntoCarrier } from "../functions/function-declaration-values.js";
import { liftFunction, type LiftedFunctionHost } from "../functions/lifted-helper-function.js";
import { irDynamic, irVal, type IrClosureSignature, type IrValueId } from "../nodes.js";
import { emitDefineDataProperty } from "../objects/define-data-property.js";
import { emitInitializedCheck } from "../realm/throw-reference-error.js";
import { isResolvedBinding, type ModuleExports } from "./module-export-resolution.js";

const DYNAMIC = irDynamic();
const EXTERNAL = irVal({ kind: "externref" });
const GETTER: IrClosureSignature = Object.freeze({ params: [], returnType: DYNAMIC });

/** One module's namespace object: its home, and each export's name with the home it reads. */
export interface ModuleNamespaceObject {
  readonly home: ModuleBindingGlobal;
  readonly exports: readonly { readonly name: string; readonly binding: ModuleBindingGlobal }[];
}

/**
 * `module`'s namespace object, if it has a home. The refusals admit no export without one where the program sees the
 * object (`refuseUnloweredImports`). Else it only holds the state of the module's evaluation, and lacks such an export.
 */
export function moduleNamespaceObject(
  module: ts.SourceFile,
  moduleExports: ModuleExports,
  homeOf: (declaration: ts.Declaration) => ModuleBindingGlobal | undefined,
): ModuleNamespaceObject | undefined {
  const home = homeOf(module);
  if (!home) return undefined;
  const exports = moduleExports.exportedNames(module).flatMap((name) => {
    const exported = moduleExports.resolve(module, name);
    const binding = isResolvedBinding(exported) ? homeOf(exported) : undefined;
    return binding ? [{ name, binding }] : [];
  });
  return { home, exports };
}

/** Make `namespace` and store it in its home. */
export function emitModuleNamespaceObject(
  cx: LiftedFunctionHost & { readonly builder: IrFunctionBuilder },
  namespace: ModuleNamespaceObject,
): void {
  const { builder } = cx;
  const object = builder.emitCall(irIntrinsicFuncRef("js.object.create-null"), [], EXTERNAL)!;
  for (const { name, binding } of namespace.exports) {
    const key = builder.emitCoerceToExternref(builder.emitStringConst(name));
    builder.emitCall(irIntrinsicFuncRef("js.object.bind-export"), [object, key, exportGetter(cx, name, binding)], null);
  }
  const tag = builder.emitCall(
    irIntrinsicFuncRef("js.object.well-known-symbol"),
    [builder.emitConst({ kind: "i32", value: WELL_KNOWN_SYMBOL_IDS.toStringTag }, irVal({ kind: "i32" }))],
    EXTERNAL,
  )!;
  // §28.3.1: not writable, not enumerable, not configurable.
  const { hasValue, writableSpecified, enumerableSpecified, configurableSpecified } = DESCRIPTOR_WORD;
  const fixed = hasValue | writableSpecified | enumerableSpecified | configurableSpecified;
  emitDefineDataProperty(builder, object, tag, builder.emitCoerceToExternref(builder.emitStringConst("Module")), fixed);
  builder.emitCall(irIntrinsicFuncRef("js.object.prevent-extensions"), [object], irVal({ kind: "i32", boolean: true }));
  builder.emitGlobalSet(namespace.home.globalRef, builder.emitBox(object, DYNAMIC));
}

/** The function that answers the export's current value, or throws while its binding is uninitialized. */
function exportGetter(
  cx: LiftedFunctionHost & { readonly builder: IrFunctionBuilder },
  name: string,
  { globalRef, tdzGlobalRef, type }: ModuleBindingGlobal,
): IrValueId {
  const read = (builder: IrFunctionBuilder): readonly IrValueId[] => {
    emitInitializedCheck(builder, name, tdzGlobalRef, true);
    return [boxIntoCarrier(builder, builder.emitGlobalGet(globalRef, type), type)];
  };
  const getter = liftFunction(cx, `${name}__export`, [], [DYNAMIC], read, GETTER);
  const closure = cx.builder.emitClosureNew(getter, GETTER, [], []);
  return cx.builder.emitCoerceToExternref(cx.builder.emitCallablePack(closure, GETTER));
}
