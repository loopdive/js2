// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../ts-api.js";
import { irSourceGlobalRef } from "../abi-bindings.js";
import { templateObjectHomes } from "../arrays/template-object-homes.js";
import type { ModuleBindingGlobal } from "../ast-lowering-plans.js";
import type { IrType } from "../core/types.js";
import type { makeIrIdentityModuleBindingResolver, IrModuleBindingIdentity } from "../modules/module-bindings.js";
import {
  isModuleInitGlobalDeclaration,
  moduleBindingLexicalFlags,
  moduleInitBindings,
} from "../modules/module-init-vars.js";
import type { IrModuleInitPlan } from "../program/startup.js";
import { scriptBlockFunctionHomes } from "../functions/annexb-block-function-values.js";
import { functionVarStores, sharesFunctionBinding } from "../modules/script-function-bindings.js";
import { isFunctionDeclarationValue, type DeclarationValue } from "../functions/function-declaration-values.js";
import { IrUnsupportedError } from "../outcomes.js";
import {
  requireIrPlanningOwnerUnitId,
  type buildIrPlanningIdentityContext,
  type IrPlanningDiagnosticOwner,
} from "../planning-identity.js";
import type { IrProgramSourcePreparation } from "./program-source.js";
import type { SourceUnitLowering } from "./program-source-units.js";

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
  globalById: Map<string, IrProgramSourcePreparation["globals"][number]>,
  globalByDeclaration: Map<ts.Declaration, IrProgramSourcePreparation["globals"][number]>,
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
 * Each declaration value's home by binding ID and by declaration. (#8300) A function's home is also each initialized
 * `var` of its name's, which stores into it (`functionVarStores`).
 */
export function prepareDeclarationValueGlobals(
  values: readonly DeclarationValue[],
  globalById: Map<string, IrProgramSourcePreparation["globals"][number]>,
  globalByDeclaration: Map<ts.Declaration, IrProgramSourcePreparation["globals"][number]>,
): void {
  for (const value of values) {
    globalById.set(value.home.globalRef.binding.bindingId, value.global);
    const stores = isFunctionDeclarationValue(value) ? functionVarStores(value.declaration) : [];
    for (const declaration of [value.declaration, ...stores]) globalByDeclaration.set(declaration, value.global);
  }
}

/**
 * The homes that no name of the source reads as such, which it adds to `globalById`: the program's block functions' and
 * (#9123) its tagged templates'.
 */
export function addHiddenHomes(
  { checker }: { readonly checker: ts.TypeChecker },
  own: readonly ts.SourceFile[],
  identity: ReturnType<typeof buildIrPlanningIdentityContext>,
  contracts: Parameters<typeof scriptBlockFunctionHomes>[3],
  startup: readonly IrModuleInitPlan[],
  globalById: Map<string, IrProgramSourcePreparation["globals"][number]>,
  globalByDeclaration: ReadonlyMap<ts.Declaration, IrProgramSourcePreparation["globals"][number]>,
): Pick<SourceUnitLowering, "blockFunctionHomes" | "templateHomes"> {
  const blockFunctionHomes = scriptBlockFunctionHomes(checker, own, identity, contracts, globalByDeclaration);
  const templateHomes = templateObjectHomes(startup, identity);
  for (const global of [...(blockFunctionHomes?.globals ?? []), ...templateHomes.values()])
    globalById.set(global.binding.globalRef.binding.bindingId, global);
  return { blockFunctionHomes, templateHomes };
}
