// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8948) The sealed constructors of one program, prepared for the lowering of its units: their shapes, the sites of
 * each source, and a global for what no instance can see change: the `prototype` of a constructor that has the same one
 * in every `new`, and the one function that a method's key always finds. Only the first use looks it up.
 */
import type { IrBindingId, IrUnitId } from "../../shared/contracts/ir-identity.js";
import type { ts } from "../../ts-api.js";
import { knownTypes } from "../analysis/object-flow/known-types.js";
import { irDynamic } from "../core/types.js";
import type { IrGlobalRef } from "../core/value-references.js";
import { type FunctionValueGlobal, moduleInitDynamicHome } from "../functions/function-declaration-values.js";
import { createIrBindingId } from "../identity-values.js";
import type { IrPlanningIdentityContext } from "../planning-identity.js";
import type { IrModuleInitPlan } from "../program/startup.js";
import { irUnitFuncRef } from "../callable-bindings.js";
import { sealedCallSites } from "./sealed-calls.js";
import { type SealedConstructor, type SealedFacts, sealedFacts } from "./sealed-facts.js";
import { type SealedHomes, sealedSites, type SealedSites } from "./sealed-instances.js";
import { sealedShapes } from "./sealed-shapes.js";

export interface SealedProgram {
  readonly sites: SealedSites;
  /** Whether every call of the function has an object as `this`, which binds as it is in sloppy code too. */
  receivesObject(unitId: IrUnitId): boolean;
}

/** The program's storage, to which the prototypes' globals are added. */
export interface SealedProgramStorage {
  readonly startup: IrModuleInitPlan[];
  readonly globals: { set(id: IrBindingId, global: FunctionValueGlobal): unknown };
  /** A source map's census admits only the globals that the source spells. */
  readonly onlySpelledGlobals: boolean;
}

/**
 * What is known of the program's sealed constructors; undefined where it has none. The analysis reads one file and
 * takes it for the whole program, so a program of several, or one that imports, has none.
 */
export function sealedProgramFacts(
  sources: readonly ts.SourceFile[],
  checker: ts.TypeChecker,
  isScript: boolean,
): SealedFacts | undefined {
  const [source] = sources;
  // The analysis takes about as long as checking the types, so a program without a `new` does without it.
  if (!source || sources.length > 1 || !/\bnew\b/.test(source.text) || /\bimport\b/.test(source.text)) return undefined;
  const facts = sealedFacts(source, knownTypes(source, checker, { isCompiled: true, isScript }));
  return facts.constructors.length > 0 ? facts : undefined;
}

export function prepareSealedProgram(
  facts: SealedFacts,
  identity: IrPlanningIdentityContext,
  storage: SealedProgramStorage,
  isStrict: (code: ts.FunctionLikeDeclaration) => boolean,
): SealedProgram {
  const unitOf = ({ layout }: SealedConstructor): IrUnitId => identity.unitIdByDeclaration.get(layout.declaration)!;
  const homes = new Map<SealedConstructor, ReadonlyMap<string, IrGlobalRef>>();
  if (!storage.onlySpelledGlobals)
    for (const maker of facts.constructors) {
      const { hasOnePrototype, keptKeys } = maker;
      const keys = [...(hasOnePrototype ? ["prototype"] : []), ...[...keptKeys].map((key) => `prototype.${key}`)];
      homes.set(
        maker,
        new Map(
          keys.flatMap((key) => {
            const home = addHome(unitOf(maker), key, identity, storage);
            return home ? [[key, home] as const] : [];
          }),
        ),
      );
    }
  const sealedHomes: SealedHomes = {
    prototype: (maker) => homes.get(maker)?.get("prototype"),
    inherited: (maker, key) => homes.get(maker)?.get(`prototype.${key}`),
  };
  const shapes = sealedShapes(facts.constructors, unitOf);
  const targetOf = (fn: ts.Node) => {
    const unitId = identity.unitIdByDeclaration.get(fn)!;
    return irUnitFuncRef({ unitId, name: identity.unitByUnitId.get(unitId)!.displayName });
  };
  return {
    sites: sealedSites(facts, shapes, sealedHomes, sealedCallSites(facts.calls, shapes, targetOf, isStrict)),
    receivesObject: (unitId) => {
      const declaration = identity.declarationByUnitId.get(unitId);
      return declaration !== undefined && facts.receivesObject(declaration);
    },
  };
}

/** Adds the global among the `var`s of the constructor's source, whose module-init owns it. */
function addHome(
  unitId: IrUnitId,
  key: string,
  identity: Pick<IrPlanningIdentityContext, "unitByUnitId" | "declarationByUnitId">,
  { startup, globals }: SealedProgramStorage,
): IrGlobalRef | undefined {
  const unit = identity.unitByUnitId.get(unitId);
  const row = startup.findIndex((plan) => plan.sourceId === unit?.sourceId);
  const plan = startup[row];
  if (!unit || !plan?.executable || !plan.unitId) return undefined;
  const name = `${unit.displayName}.${key}`;
  const bindingId = createIrBindingId({ ownerId: unit.id, domain: "global", role: `sealed:${key}` });
  const home = moduleInitDynamicHome(plan.unitId, unit.sourceId, bindingId, name, { type: irDynamic(), mutable: true });
  const { pos, end } = identity.declarationByUnitId.get(unit.id)!;
  const binding: IrModuleInitPlan["bindings"][number] = {
    declarationOrdinal: plan.bindings.length,
    names: [name],
    declarationKind: "var",
    mutable: true,
    initialization: "undefined-at-instantiation",
    globalBindingId: bindingId,
    tdzBindingId: null,
    start: pos,
    end,
  };
  startup[row] = { ...plan, bindings: [...plan.bindings, binding] };
  globals.set(bindingId, home);
  return home.binding.globalRef;
}
