// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8948) The sealed constructors of one program, prepared for the lowering of its units: their shapes, the sites of
 * each source, and a global for what no instance can see change: the `prototype` of a constructor that has the same one
 * in every `new`, and the one function that a method's key always finds. Only the first use looks it up.
 */
import type { IrBindingId, IrSourceId, IrUnitId } from "../../shared/contracts/ir-identity.js";
import type { ts } from "../../ts-api.js";
import { sealedLayoutsOf } from "../analysis/object-flow/sealed-objects.js";
import { irDynamic } from "../core/types.js";
import type { IrGlobalRef } from "../core/value-references.js";
import { type FunctionValueGlobal, moduleInitDynamicHome } from "../functions/function-declaration-values.js";
import { createIrBindingId } from "../identity-values.js";
import type { IrPlanningIdentityContext } from "../planning-identity.js";
import type { SealedConstructorId, SealedSource } from "../program/sealed-layouts.js";
import type { IrModuleInitPlan } from "../program/startup.js";
import { type SealedHomes, sealedSites, type SealedSites } from "./sealed-instances.js";
import { sealedShapes } from "./sealed-shapes.js";

export interface SealedProgram {
  sites(sourceId: IrSourceId): SealedSites;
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

const NO_SITES: SealedSource = { accesses: new Map(), constructions: new Map() };

/** What the proof allows on an instance and its struct does not answer yet. */
const NOT_LOWERED = /\b(?:new\s*\.\s*target|hasInstance|getPrototypeOf)\b/;

const spells = (sources: readonly ts.SourceFile[], what: RegExp): boolean =>
  sources.some(({ text }) => what.test(text));

/** Undefined where no constructor is sealed; the storage is then as it was. */
export function prepareSealedProgram(
  sources: readonly ts.SourceFile[],
  checker: ts.TypeChecker,
  identity: IrPlanningIdentityContext,
  storage: SealedProgramStorage,
): SealedProgram | undefined {
  // The proof takes about as long as checking the types, so a program without a `new` does without it.
  if (!spells(sources, /\bnew\b/) || spells(sources, NOT_LOWERED)) return undefined;
  const layouts = sealedLayoutsOf(sources, checker, identity);
  const shapes = sealedShapes(layouts, (id) => identity.unitByUnitId.get(id as IrUnitId)?.displayName);
  if (!shapes) return undefined;
  const homes = new Map<string, IrGlobalRef>();
  const keep = (id: SealedConstructorId, key: string): void => {
    const home = storage.onlySpelledGlobals ? undefined : addHome(id, key, identity, storage);
    if (home) homes.set(`${id} ${key}`, home);
  };
  for (const [id, verdict] of layouts.constructors) {
    if (verdict.kind !== "sealed") continue;
    if (verdict.hasOnePrototype) keep(id, "prototype");
    for (const { key, target } of verdict.methods) if (target !== undefined) keep(id, `prototype.${key}`);
  }
  const sealedHomes: SealedHomes = {
    prototype: (id) => homes.get(`${id} prototype`),
    method: (id, key) => homes.get(`${id} prototype.${key}`),
  };
  return {
    sites: (sourceId) => sealedSites(layouts.sources.get(sourceId) ?? NO_SITES, shapes, sealedHomes),
    receivesObject: (unitId) => {
      const self = layouts.signatures.get(unitId)?.self;
      return self?.kind === "object" && self.absent === undefined;
    },
  };
}

/** Adds the global among the `var`s of the constructor's source, whose module-init owns it. */
function addHome(
  id: SealedConstructorId,
  key: string,
  identity: Pick<IrPlanningIdentityContext, "unitByUnitId" | "declarationByUnitId">,
  { startup, globals }: SealedProgramStorage,
): IrGlobalRef | undefined {
  const unit = identity.unitByUnitId.get(id as IrUnitId);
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
