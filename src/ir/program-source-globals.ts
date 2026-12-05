// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../ts-api.js";
import type { IrUnitId } from "../shared/contracts/ir-identity.js";
import { irSourceGlobalRef } from "./abi-bindings.js";
import type { ModuleBindingGlobal } from "./ast-lowering-plans.js";
import type { IrType } from "./core/types.js";
import type { makeIrIdentityModuleBindingResolver, IrModuleBindingIdentity } from "./module-bindings.js";
import { isModuleInitGlobalDeclaration, moduleInitBindings } from "./module-init-vars.js";
import { IrUnsupportedError } from "./outcomes.js";
import { requireIrPlanningOwnerUnitId, type buildIrPlanningIdentityContext } from "./planning-identity.js";
import type { IrProgramSourcePreparation } from "./program-source.js";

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

/** Prepare top-level variable storage by binding ID and declaration. */
export function prepareSourceGlobals(
  sourceFiles: readonly ts.SourceFile[],
  identity: ReturnType<typeof buildIrPlanningIdentityContext>,
  moduleResolver: ReturnType<typeof makeIrIdentityModuleBindingResolver>,
  globalById: Map<string, IrProgramSourcePreparation["globals"][number]>,
  globalByDeclaration: Map<ts.Declaration, IrProgramSourcePreparation["globals"][number]>,
  diagnostic: { active: IrUnitId | undefined },
  ownsScriptVarProperty: ((node: ts.Node) => boolean) | undefined,
): void {
  for (const source of sourceFiles) {
    for (const bound of source.statements.flatMap((statement) => moduleInitBindings(statement, "with-for-in-heads"))) {
      const declaration = "unmapped" in bound ? bound.unmapped : bound.declaration;
      diagnostic.active = requireIrPlanningOwnerUnitId(identity, declaration);
      if (!ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name))
        unsupported("whole-program binding pattern requires the existing destructuring producer");
      if (ownsScriptVarProperty?.(declaration)) continue;
      if (!isModuleInitGlobalDeclaration(declaration, "with-for-in-heads")) continue; // (#7372) a nested `var` binds only where the model says
      const inspected = moduleResolver.inspectDirectBinding(declaration.name);
      if (inspected.kind !== "supported")
        unsupported(`module binding ${declaration.name.text} has no exact typed storage: ${inspected.kind}`);
      const global = inspected.identity;
      diagnostic.active = global.storageOwnerUnitId;
      const lexical = (declaration.parent.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)) !== 0;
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
    }
  }
}
