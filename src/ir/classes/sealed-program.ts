// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8948) The sealed constructors of one program, prepared for the lowering of its units: their shapes, the sites of
 * each source, and a global for what no instance can see change: the `prototype` of a constructor that has the same one
 * in every `new`, and the one function that a method's key always finds. Only the first use looks it up.
 */
import type {
  IrBindingId,
  IrFunctionIdentity,
  IrLiftedFunctionArtifactIdentity,
  IrUnitId,
} from "../../shared/contracts/ir-identity.js";
import type { ts } from "../../ts-api.js";
import { ts as api } from "../../ts-api.js";
import { knownTypesWhile } from "../analysis/object-flow/known-types.js";
import { programModules } from "../analysis/object-flow/program-modules.js";
import { whileLayoutsArePossible } from "../analysis/object-flow/sealed-layouts.js";
import type { IrProgramSourceInput } from "../prepared-program/program-source.js";
import { nativeDynamicLane, type ProgramDynamicContracts } from "../dynamic/source-dynamic-contracts.js";
import { irDynamic, type IrType } from "../core/types.js";
import type { IrGlobalRef } from "../core/value-references.js";
import type { IrFunction } from "../nodes.js";
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import { type IrDerivedUnitProvenance, recordLiftedUnitProvenance } from "../identity.js";
import { type FunctionValueGlobal, moduleInitDynamicHome } from "../functions/function-declaration-values.js";
import { createDerivedIrUnitId, createIrBindingId } from "../identity-values.js";
import type { ModuleExports } from "../modules/module-export-resolution.js";
import type { IrPlanningIdentityContext } from "../planning-identity.js";
import type { IrModuleInitPlan } from "../program/startup.js";
import { codeOf, type SealedCallable } from "./sealed-callables.js";
import { type SealedBody, sealedBodies, unreachedBody } from "./sealed-calls.js";
import type { KeptProperty } from "./kept-properties.js";
import type { NameOfOneRun } from "./names-of-one-run.js";
import type { SealedConstructor } from "./sealed-constructors.js";
import { type SealedFacts, sealedFacts, type SealedView } from "./sealed-facts.js";
import { sealedSites, type SealedSites } from "./sealed-instances.js";
import type { KeptHome, SealedHomes } from "./sealed-members.js";
import type { Access } from "./sealed-places.js";
import { F64, sealedShapes } from "./sealed-shapes.js";

export interface SealedProgram {
  readonly sites: SealedSites;
  /** The bodies of the functions with the text of `fn` that direct calls run, where there are any. */
  bodiesOf(fn: ts.Node): SealedTextBodies | undefined;
  /** (#9658) The global of a name that the function with this body binds, if the function runs once and shares it. */
  oneRunHome(name: string, body: ts.Node): FunctionValueGlobal | undefined;
  /**
   * `lowered` with the bodies that `unitId` holds besides its own and that are not in it, each as one that aborts: the
   * code that would make their functions was refused, so no call ever gets to them, but the program can still name them.
   */
  withUnreached<T extends LoweredBodies>(unitId: IrUnitId, lowered: T, allocations: AllocSiteRegistry): T;
  /** Whether the local starts with a value of one proven type and later gets another, so only the dynamic value fits. */
  changesType(local: ts.VariableDeclaration): boolean;
  /** Whether every call of the function has an object as `this`, which binds as it is in sloppy code too. */
  receivesObject(unitId: IrUnitId): boolean;
}

/** The body of a function that a helper makes for one of its calls, and what its places are lowered with. */
export interface SealedBodyApart extends SealedBody {
  readonly identity: IrLiftedFunctionArtifactIdentity;
  readonly sites: SealedSites;
}

export interface SealedTextBodies {
  /** The one for every call, also of the function object. */
  readonly shared: SealedBody | undefined;
  /** Those that only direct calls reach. */
  readonly apart: readonly SealedBodyApart[];
}

/** The functions that the lowering of one unit made besides its own. */
interface LoweredBodies {
  readonly lifted: readonly IrFunction[];
  readonly liftedUnitProvenance: readonly IrDerivedUnitProvenance[];
}

/** The program's storage, to which the prototypes' globals are added. */
export interface SealedProgramStorage {
  readonly startup: IrModuleInitPlan[];
  readonly globalById: { set(id: IrBindingId, global: FunctionValueGlobal): unknown };
  readonly globalByDeclaration: { set(declaration: ts.Node, global: FunctionValueGlobal): unknown };
  /** With a source map, its census admits only the globals that the source spells. */
  readonly sourceMapRequest: object | undefined;
}

/**
 * Whether the analysis of a program with `source`, which costs about as much as checking its types, can find something:
 * the source makes objects with a constructor of the program.
 */
const mayHaveSealed = (source: ts.SourceFile, checker: ts.TypeChecker): boolean =>
  contains(source, (node) => api.isNewExpression(node) && !isGlobalName(node.expression, source, checker));

const contains = (node: ts.Node, isWanted: (node: ts.Node) => boolean): boolean =>
  isWanted(node) || api.forEachChild(node, (child) => contains(child, isWanted)) === true;

/** Whether `node` is a name that `source` does not declare, as in `new Map()`. */
const isGlobalName = (node: ts.Expression, source: ts.SourceFile, checker: ts.TypeChecker): boolean =>
  api.isIdentifier(node) &&
  !checker.getSymbolAtLocation(node)?.declarations?.some((declaration) => declaration.getSourceFile() === source);

/**
 * What is known of the program's sealed constructors; undefined where it has none, or too few to pay. `sources` stand in
 * the order in which they run. (#9165) Several are analysed together, where the imports between them say all that each gets
 * of the others. A library and a program on one (#8635) have none: the analysis would take the one for all of the program.
 * Nor has a build that guards keys (#9190): the analysis does not know that such a key misses a built-in.
 */
export function sealedProgramFacts(
  sources: readonly ts.SourceFile[],
  {
    checker,
    entrySource,
    entrySourceGoal,
    libraryRole,
    guardsKeys,
    policy,
  }: Pick<
    IrProgramSourceInput,
    "checker" | "entrySource" | "entrySourceGoal" | "libraryRole" | "guardsKeys" | "policy"
  >,
  exports: ModuleExports,
  hasGlobals: boolean,
): SealedFacts | undefined {
  const entry = entrySource ?? sources[0];
  if (
    !nativeDynamicLane(policy) ||
    libraryRole ||
    guardsKeys ||
    !entry ||
    !sources.some((source) => mayHaveSealed(source, checker))
  )
    return undefined;
  const isScript = entrySourceGoal === "script";
  const modules = programModules({ sources, entry, isScript }, checker, exports);
  if (!modules) return undefined;
  const assumptions = { isCompiled: true, isScript, modules };
  const known = knownTypesWhile(whileLayoutsArePossible(), entry, checker, assumptions);
  const facts = known && sealedFacts(known, hasGlobals);
  return facts?.constructors.length && facts.areWorthStructs ? facts : undefined;
}

/** What the lowering needs of `facts`; the storage gets the globals of the prototypes. */
export function prepareSealedProgram(
  facts: SealedFacts,
  identity: IrPlanningIdentityContext,
  storage: SealedProgramStorage,
  { codeStrictness }: Pick<ProgramDynamicContracts, "codeStrictness">,
): SealedProgram {
  const isStrict = (code: ts.FunctionLikeDeclaration): boolean => codeStrictness(code).functionCodeStrict === true;
  /** The unit of the constructor, or the one around the literal. */
  const unitOf = ({ isLiteral, layout: { declaration } }: SealedConstructor): IrUnitId => {
    const own = isLiteral ? undefined : codeOf(declaration);
    return own ? identity.unitIdByDeclaration.get(own)! : unitAround(declaration, identity);
  };
  const homes = new Map<SealedConstructor, ReadonlyMap<string, IrGlobalRef>>();
  if (!storage.sourceMapRequest)
    for (const maker of facts.constructors) {
      const { hasOnePrototype, kept } = maker;
      const keys = [...(hasOnePrototype ? ["prototype"] : []), ...[...kept.keys()].map((key) => `prototype.${key}`)];
      homes.set(
        maker,
        new Map(
          keys.flatMap((key) => {
            const { isLiteral, ordinal, layout } = maker;
            const role = `sealed${isLiteral ? "-literal" : ""}:${key}`;
            const spec = { name: key, role, ordinal, span: layout.declaration };
            const home = addGlobal(unitOf(maker), spec, identity, storage);
            return home ? [[key, home.binding.globalRef] as const] : [];
          }),
        ),
      );
    }
  const propertyHomes = homesOfProperties(facts, identity, storage);
  const homesByStore = new Map(
    [...propertyHomes].flatMap(([{ stores }, home]) => stores.map((store) => [store as ts.Node, home] as const)),
  );
  const sealedHomes: SealedHomes = {
    prototype: (maker) => homes.get(maker)?.get("prototype"),
    inherited: (maker, key) => homes.get(maker)?.get(`prototype.${key}`),
    property: (property) => propertyHomes.get(property),
    stored: (access) => homesByStore.get(access),
  };
  const oneRunHomes = homesOfOneRun(facts.oneRun, identity, storage);
  const shapes = sealedShapes(facts, unitOf);
  const bodies = sealedBodies(facts, shapes, bodyIdentities(facts, identity), isStrict);
  const sitesOf = (view: SealedView): SealedSites => sealedSites(view, shapes, sealedHomes, bodies);
  const sites = sitesOf(facts);
  const byText = new Map<ts.Node, SealedTextBodies>();
  for (const [callable, body] of bodies) {
    const { shared, apart } = byText.get(callable.fn) ?? { shared: undefined, apart: [] };
    const { isApart } = callable;
    const own = isApart ? [{ ...body, sites: sitesOf(facts.bodies.get(callable)!) } as SealedBodyApart] : [];
    byText.set(callable.fn, { shared: isApart ? shared : body, apart: [...apart, ...own] });
  }
  const allApart = [...byText.values()].flatMap(({ apart }) => apart);
  const derived = [...bodies.values()].filter(isDerived);
  const everySites = [sites, ...allApart.map((body) => body.sites)];
  return {
    sites,
    bodiesOf: (fn) => byText.get(fn),
    oneRunHome: (name, body) => oneRunHomes.get(body)?.get(name),
    withUnreached(unitId, lowered, allocations) {
      const made = new Set(lowered.lifted.map((fn) => fn.unitId));
      const missing = derived.filter(
        ({ identity: { unitId: own, parentId } }) =>
          !made.has(own) && identity.unitByUnitId.get(parentId)!.terminalOwnerId === unitId,
      );
      const liftedUnitProvenance = [...lowered.liftedUnitProvenance];
      for (const body of missing) recordLiftedUnitProvenance(body.identity, { liftedUnitProvenance });
      const lifted = [...lowered.lifted, ...missing.map((body) => unreachedBody(body, allocations))];
      return { ...lowered, lifted, liftedUnitProvenance };
    },
    changesType: (local) => everySites.some((each) => each.changesType(local)),
    receivesObject: (unitId) => {
      const declaration = identity.declarationByUnitId.get(unitId);
      return declaration !== undefined && facts.receivesObject(declaration);
    },
  };
}

const isDerived = (body: SealedBody): body is SealedBody & { readonly identity: IrLiftedFunctionArtifactIdentity } =>
  body.identity.parentId !== undefined;

/**
 * The unit of each body: that of the function's text, and one derived from it for each that only direct calls run.
 * (#9410) The unit of a declaration at the top, and (#9425) of a class member, is the code of its function object, so its body is a
 * derived one too.
 */
function bodyIdentities(
  { bodies }: SealedFacts,
  { unitIdByDeclaration, unitByUnitId }: IrPlanningIdentityContext,
): (callable: SealedCallable) => IrFunctionIdentity {
  const others = new Map<ts.Node, SealedCallable[]>();
  const isOther = ({ fn, isApart }: SealedCallable): boolean => isApart || !isClosure(fn);
  for (const callable of bodies.keys())
    if (isOther(callable)) others.set(callable.fn, [...(others.get(callable.fn) ?? []), callable]);
  return (callable) => {
    const parentId = unitIdByDeclaration.get(callable.fn)!;
    const { displayName } = unitByUnitId.get(parentId)!;
    if (!isOther(callable)) return { unitId: parentId, name: displayName };
    const provenance = { parentId, role: "sealed-body", ordinal: others.get(callable.fn)!.indexOf(callable) } as const;
    return {
      unitId: createDerivedIrUnitId(provenance),
      name: `${displayName}__${callable.isApart ? "of_call" : "body"}_${provenance.ordinal}`,
      ...provenance,
    };
  };
}

const isClosure = (fn: ts.Node): boolean =>
  api.isFunctionExpression(fn) || (api.isFunctionDeclaration(fn) && !api.isSourceFile(fn.parent));

/** The unit whose code `node` is part of. */
function unitAround(
  node: ts.Node,
  { unitIdByDeclaration, moduleInitUnitIdBySourceFile }: IrPlanningIdentityContext,
): IrUnitId {
  const unit = api.findAncestor(node, (each) => unitIdByDeclaration.has(each));
  return unit ? unitIdByDeclaration.get(unit)! : moduleInitUnitIdBySourceFile.get(node.getSourceFile())!;
}

/** (#9690) The globals of the properties that the program uses as variables. */
function homesOfProperties(
  facts: SealedFacts,
  identity: IrPlanningIdentityContext,
  storage: SealedProgramStorage,
): ReadonlyMap<KeptProperty, KeptHome> {
  if (storage.sourceMapRequest) return new Map();
  const isNumber = new Map<KeptProperty, boolean>();
  for (const { keptReads, typeOf } of [facts, ...facts.bodies.values()])
    for (const [access, property] of keptReads) {
      const { kind, nullable } = typeOf(access as Access);
      const readsNumber = (kind === "number" || kind === "int32") && nullable === "never";
      isNumber.set(property, readsNumber && isNumber.get(property) !== false);
    }
  return new Map(
    [...isNumber].flatMap(([property, holdsNumber], ordinal) => {
      const [span] = property.stores;
      const spec = { name: property.key, role: "kept-property", ordinal, span: span! };
      const home = addGlobal(unitAround(span!, identity), spec, identity, storage, holdsNumber ? F64 : irDynamic());
      return home ? [[property, { global: home.binding.globalRef, isNumber: holdsNumber }] as const] : [];
    }),
  );
}

/** The globals of the names, by the body of their function. Each of their declarations stores there. */
function homesOfOneRun(
  names: readonly NameOfOneRun[],
  identity: IrPlanningIdentityContext,
  storage: SealedProgramStorage,
): ReadonlyMap<ts.Node, ReadonlyMap<string, FunctionValueGlobal>> {
  const homes = new Map<ts.Node, Map<string, FunctionValueGlobal>>();
  for (const { name, body, declarations } of names) {
    const unitId = identity.unitIdByDeclaration.get(body.parent)!;
    const home = addGlobal(
      unitId,
      { name, role: `one-run:${name}`, ordinal: 0, span: declarations[0]! },
      identity,
      storage,
    );
    if (!home) continue;
    homes.set(body, (homes.get(body) ?? new Map()).set(name, home));
    for (const declaration of declarations) storage.globalByDeclaration.set(declaration, home);
  }
  return homes;
}

/** What a global of the sealed program is called, and where the source has a place for it. */
interface GlobalSpec {
  readonly name: string;
  readonly role: string;
  readonly ordinal: number;
  readonly span: ts.Node;
}

/** Adds the global among the `var`s of the unit's source, whose module-init owns it. */
function addGlobal(
  unitId: IrUnitId,
  { name: key, role, ordinal, span: { pos, end } }: GlobalSpec,
  identity: Pick<IrPlanningIdentityContext, "unitByUnitId">,
  { startup, globalById }: SealedProgramStorage,
  type: IrType = irDynamic(),
): FunctionValueGlobal | undefined {
  const unit = identity.unitByUnitId.get(unitId);
  const row = startup.findIndex((plan) => plan.sourceId === unit?.sourceId);
  const plan = startup[row];
  if (!unit || !plan?.executable || !plan.unitId) return undefined;
  const name = `${unit.displayName}.${key}`;
  const bindingId = createIrBindingId({ ownerId: unit.id, domain: "global", role, ordinal });
  const home = moduleInitDynamicHome(plan.unitId, unit.sourceId, bindingId, name, { type, mutable: true });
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
  globalById.set(bindingId, home);
  return home;
}
