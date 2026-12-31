// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { grouped } from "../analysis/grouped.js";
import { ts } from "../../ts-api.js";
import { irSourceGlobalRef } from "../abi-bindings.js";
import type { ModuleBindingGlobal } from "../ast-lowering-plans.js";
import type { IrType } from "../core/types.js";
import type { makeIrIdentityModuleBindingResolver, IrModuleBindingIdentity } from "../modules/module-bindings.js";
import {
  isModuleInitGlobalDeclaration,
  moduleBindingLexicalFlags,
  moduleInitBindings,
} from "../modules/module-init-vars.js";
import { functionVarStores, sharesFunctionBinding } from "../modules/script-function-bindings.js";
import {
  isFunctionDeclarationValue,
  type DeclarationValue,
  type FunctionValueGlobal,
} from "../functions/function-declaration-values.js";
import { IrUnsupportedError } from "../outcomes.js";
import {
  requireIrPlanningOwnerUnitId,
  type buildIrPlanningIdentityContext,
  type IrPlanningDiagnosticOwner,
  type IrPlanningIdentityContext,
} from "../planning-identity.js";
import type { ModuleExports } from "../modules/module-export-resolution.js";
import { type IrModuleInitPlan, runsAtStartup } from "../program/startup.js";
import type { IrProgramSourcePreparation } from "./program-source.js";

/** Where a source's variable or a function's value lives. */
export interface PreparedSourceGlobal {
  readonly binding: ModuleBindingGlobal;
  readonly identity: IrModuleBindingIdentity | FunctionValueGlobal["identity"];
}

function unsupported(detail: string): never {
  throw new IrUnsupportedError("type-resolution-unsupported", "build", detail);
}

function storageType(identity: IrModuleBindingIdentity): IrType {
  const value = identity.valueKind;
  switch (value.kind) {
    case "f64":
      return { kind: "val", val: { kind: "f64" } };
    case "i32":
      return { kind: "val", val: { kind: "i32", boolean: true } };
    case "string":
      return { kind: "string" };
    case "dynamic":
      return { kind: "dynamic" };
    default:
      return unsupported(`whole-program source storage has no typed carrier for ${value.kind}`);
  }
}

/**
 * Prepare top-level variable storage by binding ID and declaration. Returns the sources that own a dynamic global
 * (`IrModuleInitPlan.storesUndefined`).
 */
export function prepareSourceGlobals(
  sourceFiles: readonly ts.SourceFile[],
  identity: ReturnType<typeof buildIrPlanningIdentityContext>,
  moduleResolver: ReturnType<typeof makeIrIdentityModuleBindingResolver>,
  globalById: Map<string, PreparedSourceGlobal>,
  globalByDeclaration: Map<ts.Node, PreparedSourceGlobal>,
  diagnostic: IrPlanningDiagnosticOwner,
  ownsScriptVarProperty: ((node: ts.Node) => boolean) | undefined,
): ReadonlySet<ts.SourceFile> {
  const undefinedStores = new Set<ts.SourceFile>();
  for (const source of sourceFiles) {
    const bindings = source.statements.flatMap((statement) => moduleInitBindings(statement, "with-for-in-of-heads"));
    for (const bound of bindings) {
      const declaration = "unmapped" in bound ? bound.unmapped : bound.declaration;
      diagnostic.active = requireIrPlanningOwnerUnitId(identity, declaration);
      if (!ts.isIdentifier(declaration.name))
        unsupported("whole-program binding pattern requires the existing destructuring producer");
      if (ownsScriptVarProperty?.(declaration) || sharesFunctionBinding(declaration)) continue;
      if (!isModuleInitGlobalDeclaration(declaration, "with-for-in-of-heads")) continue; // (#7372) a nested `var` binds only where the model says
      const inspected = moduleResolver.inspectDirectBinding(declaration.name);
      if (inspected.kind !== "supported")
        unsupported(`module binding ${declaration.name.text} has no exact typed storage: ${inspected.kind}`);
      const global = inspected.identity;
      diagnostic.active = global.storageOwnerUnitId;
      const lexical = moduleBindingLexicalFlags(declaration) !== 0;
      const binding: ModuleBindingGlobal = {
        ownerUnitId: global.ownerUnitId,
        globalRef: irSourceGlobalRef(global.globalBindingId, declaration.name.text),
        tdzGlobalRef: lexical ? irSourceGlobalRef(global.tdzBindingId, `${declaration.name.text}$tdz`) : null,
        globalName: declaration.name.text,
        tdzGlobalName: lexical ? `${declaration.name.text}$tdz` : null,
        type: storageType(global),
      };
      const entry = globalById.get(global.globalBindingId) ?? { binding, identity: global };
      globalById.set(global.globalBindingId, entry);
      globalByDeclaration.set(declaration, entry);
      if (entry.binding.type.kind === "dynamic") undefinedStores.add(source);
    }
  }
  return undefinedStores;
}

/**
 * The unit that fills the homes a source's bindings have before its code runs (§16.2.1.6.4 InitializeEnvironment), with
 * the hoisted `undefined` of a `var`, a function object or a namespace object: the source's module-init, or (#9042) the
 * first one that runs where a module on an import cycle may read the source's bindings before that.
 */
export function instantiation(
  sources: readonly ts.SourceFile[],
  values: readonly DeclarationValue[],
  startup: readonly IrModuleInitPlan[],
  { moduleInitUnitIdBySourceFile }: Pick<IrPlanningIdentityContext, "moduleInitUnitIdBySourceFile">,
  { mayRunBeforeItsImports }: Pick<ModuleExports, "mayRunBeforeItsImports">,
) {
  const first = startup.find(runsAtStartup)?.unitId;
  const instantiatingUnit = (source: ts.SourceFile) =>
    first && mayRunBeforeItsImports(source) ? first : moduleInitUnitIdBySourceFile.get(source);
  return {
    instantiatingUnit,
    modulesOf: grouped(sources, instantiatingUnit),
    functionsOf: grouped(values.filter(isFunctionDeclarationValue), ({ declaration }) =>
      instantiatingUnit(declaration.getSourceFile()),
    ),
  };
}

/**
 * Each declaration value's home by binding ID and by declaration. (#8300) A function's home is also each initialized
 * `var` of its name's, which stores into it (`functionVarStores`).
 */
export function prepareDeclarationValueGlobals(
  values: readonly DeclarationValue[],
  globalById: Map<string, PreparedSourceGlobal>,
  globalByDeclaration: Map<ts.Node, PreparedSourceGlobal>,
): void {
  for (const value of values) {
    globalById.set(value.home.globalRef.binding.bindingId, value.global);
    const stores = isFunctionDeclarationValue(value) ? functionVarStores(value.declaration) : [];
    for (const declaration of [value.declaration, ...stores]) globalByDeclaration.set(declaration, value.global);
  }
}
