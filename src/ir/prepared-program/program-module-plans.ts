// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What the shared functions of module evaluation read of the program: (#8894) the modules its `import()` calls reach,
 * and (#9209) its graph of modules that await, with the unit that stores the `undefined` its globals start from.
 */
import { grouped } from "../analysis/grouped.js";
import type { ProgramDynamicContracts } from "../dynamic/source-dynamic-contracts.js";
import { isJsonFileModule, moduleTypeOf, type ModuleType } from "../../shared/contracts/typed-module.js";
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import type { ts } from "../../ts-api.js";
import { suspendsAtAwait } from "../async/generator-selection.js";
import { irUnitFuncRef } from "../core/callable-bindings.js";
import type { AsyncModuleInit } from "../modules/async-module-evaluation.js";
import type { ImportTarget } from "../modules/dynamic-imports.js";
import type { ImportCallPlan } from "../modules/import-call-lowering.js";
import type { SourceUnitLowering } from "./program-source-units.js";

type SourceGlobal = SourceUnitLowering["globals"][number];

/** Each module sees its own declarations in program order. Site order also assigns the global homes. */
export function moduleDeclarations({ declarationValues, blockFunctions, homeSites }: ProgramDynamicContracts) {
  return {
    valuesIn: grouped(declarationValues, (node) => node.getSourceFile()),
    blocksIn: grouped(blockFunctions, ({ declaration }) => declaration.getSourceFile()),
    sitesIn: grouped(homeSites, (site) => site.getSourceFile()),
  };
}

export const sourceIndex = (
  { inventory, sourceIdBySourceFile }: SourceUnitLowering["identity"],
  source: ts.SourceFile,
): number => inventory.sources.findIndex(({ id }) => id === sourceIdBySourceFile.get(source));

/** The program's modules as its `import()` functions reach them. The refusals admit none without a namespace. */
export function importCallPlan({ identity, imports, globalByDeclaration, input }: SourceUnitLowering): ImportCallPlan {
  const sourceAt = (index: number) => identity.sourceFileBySourceId.get(identity.inventory.sources[index]!.id)!;
  const indexOf = (module: ts.SourceFile) => sourceIndex(identity, module);
  const homeOf = (declaration: ts.Node) => globalByDeclaration.get(declaration)!.binding;
  const evaluationOf = (module: ts.SourceFile) => homeOf(module.endOfFileToken);
  const initializerOf = (module: ts.SourceFile) => {
    const unitId = identity.moduleInitUnitIdBySourceFile.get(module)!;
    return irUnitFuncRef({ unitId, name: identity.terminalByUnitId.get(unitId)!.displayName });
  };
  const graph = imports.asyncGraph;
  const startable = (module: ts.SourceFile) => ({
    source: indexOf(module),
    evaluation: evaluationOf(module),
    awaits: suspendsAtAwait(module),
  });
  const cycleOf = (module: ts.SourceFile) => graph!.cycleOf(module).map(evaluationOf);
  const requested = (module: ts.SourceFile) => ({ ...startable(module), cycle: cycleOf(module) });
  const below = (module: ts.SourceFile) => graph!.reachableFrom(module).map(requested);
  return {
    importsOf: (source, phase) => {
      const owner = sourceAt(source);
      const { targets, unloadable, takeOptions } = imports.sitesOf.get(owner)!.get(phase)!;
      const nodeLoader =
        phase === "evaluation" && typeof input.virtualFilenames?.get(input.entrySource.fileName) === "object";
      const names = ({ module: { fileName }, specifiers }: ImportTarget) => {
        const type: ModuleType | undefined = nodeLoader && isJsonFileModule(fileName) ? "json" : moduleTypeOf(fileName);
        return { specifiers, type };
      };
      const modules = targets.map((target) => {
        const { module } = target;
        if (phase === "defer") {
          const evaluates = { graphFrom: indexOf(imports.evaluator!), deferred: below(module) };
          return { ...names(target), namespace: homeOf(imports.deferredNamespaces.get(module)!), evaluates };
        }
        const evaluates = graph?.modules.includes(module)
          ? { graphFrom: indexOf(module) }
          : imports.evaluationOrder(module).map(indexOf);
        return { ...names(target), namespace: homeOf(target.sourceBinding ?? module), evaluates };
      });
      return { modules, unloadable: unloadable.map(names), takeOptions, nodeLoader };
    },
    deferredModule: (source) => {
      const module = sourceAt(source);
      return { initializer: initializerOf(module), namespace: homeOf(module) };
    },
    evaluatedModule: (source) => ({ graph: below(sourceAt(source)), namespace: homeOf(sourceAt(source)) }),
    asyncModule: (source) => {
      const module = sourceAt(source);
      return {
        ...startable(module),
        initializer: initializerOf(module),
        requests: graph!
          .requestsOf(module)
          .map((request) => (request.deferred ? { deferred: below(request.module) } : requested(request.module))),
        waits: graph!.waitsOf(module).map((wait) => ({ evaluation: evaluationOf(wait.module), inCycle: wait.inCycle })),
      };
    },
    cycleOf: (source) => cycleOf(sourceAt(source)),
    asyncModules: () => graph!.modules.map(startable),
  };
}

/** The entry's initializer where it starts a graph of modules that await: the program calls it twice. */
const graphStart = ({ input, identity, imports }: SourceUnitLowering): IrUnitId | undefined =>
  imports.asyncGraph?.modules.includes(input.entrySource)
    ? identity.moduleInitUnitIdBySourceFile.get(input.entrySource)
    : undefined;

/**
 * The unit before whose code a global of the dynamic value is `undefined`. A module's evaluation has none: it is there
 * before the module's initializer runs.
 */
function hoistingUnit({ identity, instantiatingUnit, imports, globalByDeclaration }: SourceUnitLowering) {
  const evaluations = new Set(
    imports.asyncGraph?.modules.map(({ endOfFileToken }) => globalByDeclaration.get(endOfFileToken)),
  );
  return (global: SourceGlobal): IrUnitId | undefined =>
    evaluations.has(global)
      ? undefined
      : instantiatingUnit(identity.sourceFileBySourceId.get(global.identity.sourceId)!);
}

/**
 * The unit whose first instructions store the hoisted `undefined` of a dynamic global of the program. {@link graphStart}
 * stores its own, the first time it runs (`AsyncModuleInit.hoisted`).
 */
export function storingUnit(lowering: SourceUnitLowering): (global: SourceGlobal) => IrUnitId | undefined {
  const unitOf = hoistingUnit(lowering);
  const start = graphStart(lowering);
  return (global) => {
    const unit = unitOf(global);
    return unit === start ? undefined : unit;
  };
}

/** How `source`, whose initializer is `unit`, takes part in the program's graph of modules that await, if it has one. */
export function asyncModuleInit(
  lowering: SourceUnitLowering,
  source: ts.SourceFile,
  unit: IrUnitId,
): AsyncModuleInit | undefined {
  const evaluation = lowering.globalByDeclaration.get(source.endOfFileToken)?.binding;
  if (!evaluation) return undefined;
  const init = { source: sourceIndex(lowering.identity, source), evaluation };
  if (unit !== graphStart(lowering)) return init;
  const unitOf = hoistingUnit(lowering);
  const hoisted = lowering.globals.filter(
    (global) => global.binding.type.kind === "dynamic" && unitOf(global) === unit,
  );
  return { ...init, hoisted: hoisted.map(({ binding }) => binding.globalRef) };
}
