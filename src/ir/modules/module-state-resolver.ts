// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8844) What the lowering of a unit of `source` asks about `import()`, module evaluation and `import.meta`. */
import { ts } from "../../ts-api.js";
import type { ModuleBindingGlobal } from "../ast-lowering-plans.js";
import { irUnitFuncRef } from "../callable-bindings.js";
import type { IrFromAstResolver } from "../from-ast.js";
import type { IrFuncRef } from "../nodes.js";
import type { IrPlanningIdentityContext } from "../planning-identity.js";
import type { LoadedModule } from "./dynamic-import-lowering.js";
import { importerDirectory, type DynamicImports, type DynamicImportTarget } from "./dynamic-imports.js";
import { importMetaDeclaration } from "./module-state-homes.js";

/** The slice of the Prepared lowering plan (`SourceUnitLowering`) the answers read. */
interface ModuleStateInput<G> {
  readonly identity: Pick<IrPlanningIdentityContext, "moduleInitUnitIdBySourceFile" | "terminalByUnitId">;
  readonly dynamicImports: DynamicImports;
  readonly globalByDeclaration: ReadonlyMap<ts.Node, G>;
}

/** `unitBinding`: a home as the unit reads it. */
export function moduleStateResolver<G>(
  { identity, dynamicImports, globalByDeclaration }: ModuleStateInput<G>,
  source: ts.SourceFile,
  unitBinding: (global: G) => ModuleBindingGlobal,
): Pick<IrFromAstResolver, "moduleEvaluation" | "importMetaHome" | "dynamicImportSite"> {
  const homeOf = (declaration: ts.Node | undefined): ModuleBindingGlobal | undefined => {
    const global = declaration && globalByDeclaration.get(declaration);
    return global && unitBinding(global);
  };
  /** The module's init, if it runs code: one that does not has nothing to evaluate. */
  const initOf = (module: ts.SourceFile): IrFuncRef | undefined => {
    const unitId = identity.moduleInitUnitIdBySourceFile.get(module);
    return unitId && irUnitFuncRef({ unitId, name: identity.terminalByUnitId.get(unitId)!.displayName });
  };
  const loads = ({ module, error }: DynamicImportTarget): LoadedModule => {
    if (error !== undefined) return error;
    const [init, namespace] = [initOf(module), homeOf(module)];
    return init && namespace ? { init, namespace } : { throws: "%Error%", message: "it is compiled as a Script" };
  };
  return {
    moduleEvaluation: () => {
      const home = homeOf(source.endOfFileToken);
      return home && { home, requested: dynamicImports.requested(source).flatMap((module) => initOf(module) ?? []) };
    },
    importMetaHome: () => homeOf(importMetaDeclaration(source)),
    dynamicImportSite: (call) => {
      const targets = dynamicImports.targets.get(call);
      const [specifier] = call.arguments;
      return (
        targets && {
          directory: specifier && ts.isStringLiteralLike(specifier) ? undefined : importerDirectory(source),
          targets: targets.map((target) => ({ specifier: target.specifier, loads: loads(target) })),
        }
      );
    },
  };
}
