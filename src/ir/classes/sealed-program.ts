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
import { REALM_MATH_ALGORITHMS } from "../../shared/contracts/math-methods.js";
import { sourceRunsDynamicCode, sourceMayWriteUnspelledMember } from "../../shared/intrinsic-prototype-writes.js";
import { makesRealms } from "../realm/realm-entry.js";
import { classFields } from "../../shared/class-syntax.js";
import { subscribers } from "../../shared/subscribers.js";
import { ts as api } from "../../ts-api.js";
import { type RealmNeeds, realmNeeds } from "../analysis/object-flow/realm-needs.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import { programTypes, type WholeProgram } from "../analysis/object-flow/whole-program.js";
import { OWN_PROPERTY_TESTS } from "../core/own-property-tests.js";
import { leavesBuiltIns, ownSources, sourcesOfLibraries } from "../realm-library/program-parts.js";
import type { IrProgramSourceInput } from "../prepared-program/program-source.js";
import { nativeDynamicLane, type ProgramDynamicContracts } from "../dynamic/source-dynamic-contracts.js";
import { arrayTypes } from "../dynamic/source-number-vectors.js";
import { typedArrayVectors } from "../dynamic/typed-array-vectors.js";
import type { NumberArrays } from "../arrays/number-arrays.js";
import { irDynamic, type IrType } from "../core/types.js";
import { numberArraysOf } from "./number-arrays.js";
import type { IrGlobalRef } from "../core/value-references.js";
import type { IrFunction } from "../nodes.js";
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import { type IrDerivedUnitProvenance, recordLiftedUnitProvenance } from "../identity.js";
import { type FunctionValueGlobal, moduleInitDynamicHome } from "../functions/function-declaration-values.js";
import { isFunctionPlace } from "../functions/function-places.js";
import { planSourceGoal } from "../functions/this-binding.js";
import { createDerivedIrUnitId, createIrBindingId } from "../identity-values.js";
import { realmMathPlan } from "../realm/realm-static-call.js";
import type { ModuleExports } from "../modules/module-export-resolution.js";
import type { IrPlanningIdentityContext } from "../planning-identity.js";
import type { IrModuleInitPlan } from "../program/startup.js";
import { isOnProvenLibrary, libraryBringsConsole } from "../realm-library/program-parts.js";
import { codeOf, type SealedCallable } from "./sealed-callables.js";
import { unitAround, unitOfCode, unitOfMaker, unitOfShared } from "./sealed-units.js";
import { type SealedBody, sealedBodies, type SharedBody, unreachedBody } from "./sealed-calls.js";
import type { KeptHome, KeptProperty } from "./kept-properties.js";
import { holdsNumber } from "../analysis/object-flow/sealed-layouts.js";
import type { NameOfOneRun } from "./names-of-one-run.js";
import type { SealedConstructor } from "./sealed-constructors.js";
import { type SealedFacts, sealedFacts, type SealedView } from "./sealed-facts.js";
import { sealedSites, type SealedSites } from "./sealed-instances.js";
import type { HomeOwner, SealedHomes } from "./sealed-members.js";
import type { Access } from "../analysis/object-flow/source-index.js";
import { F64, sealedShapes } from "./sealed-shapes.js";

export interface SealedProgram {
  readonly sites: SealedSites;
  /** (#9872) What the program does with growing arrays of numbers, where the program has proven arrays. */
  readonly numberArrays: NumberArrays | undefined;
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
  /** (#9530) `SealedCallable.before`. */
  readonly before: SealedBody | undefined;
  /** (#9530) The fields that the body gives their first values, where it is the code of a class's fields. */
  readonly fields: readonly ts.PropertyDeclaration[];
}

export interface SealedTextBodies {
  /** The one for every call, also of the function object. */
  readonly shared: SharedBody | undefined;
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

export interface ProgramObjectFacts {
  /** Only where structs are worth it. */
  readonly sealedFacts?: SealedFacts;
  readonly tableMemory?: SealedFacts["tableMemory"];
  /** (#9568) The escape proof belongs to the program. Only linear memory reclaims these blocks itself. */
  readonly temporaryConstructions?: SealedFacts["temporaryConstructions"];
  /** (#9902) Whether the program can turn a function object of this function into text. Unknown counts as yes. */
  readonly becomesText?: (fn: ts.Node) => boolean;
  readonly needs?: RealmNeeds;
  /** (#10174) Whether the program's own code leaves the methods of `String.prototype` as they are. */
  readonly keepsStringMethods?: boolean;
  readonly objectMethods?: { readonly keys: boolean; readonly ownPropertyCalls: boolean };
  /** Whether even computed stores and calls leave the console methods alone. */
  readonly keepsConsoleMethods?: boolean;
  /** The methods of `Math` with a direct call that even computed stores and calls leave alone. */
  readonly keptMathMethods?: ReadonlySet<string>;
}

type WholeProgramInput = Pick<
  IrProgramSourceInput,
  "entrySource" | "entrySourceGoal" | "libraryRole" | "guardsKeys" | "prefer"
>;

/** (#10777) What a tool is told of the analysis that one compile lowers with. */
export interface ProgramObjects {
  readonly types: KnownTypes;
  /** As `sealedFacts` takes it. */
  readonly isVector: (allocation: ts.NewExpression) => boolean;
  /** Stated also where the program is not worth structs. */
  readonly facts: SealedFacts;
}

const watchers = subscribers<ProgramObjects | undefined>();

/**
 * Internal seam for the tools that compare what a compile knows with the code that it writes. Every compile that asks
 * for the facts of its objects tells: one that gets none tells that, so that no listener takes an earlier answer for it.
 */
export const subscribeProgramObjects = watchers.subscribe;

/**
 * `sourceFiles` as one program for the object flow; undefined for a library (#8635), and for a program on one that may
 * have changed the built-ins.
 */
export function wholeProgram(
  sourceFiles: readonly ts.SourceFile[],
  { entrySource, entrySourceGoal, libraryRole, guardsKeys, prefer }: WholeProgramInput,
): WholeProgram | undefined {
  const entry = entrySource ?? ownSources(sourceFiles)[0];
  if (!entry || (libraryRole && !isOnProvenLibrary(entry))) return undefined;
  const isScript = planSourceGoal(entry, entrySourceGoal)(entry) === "script";
  return { sourceFiles, entry, isScript, guardsKeys, prefer };
}

/**
 * What is known of the objects that the program's constructors make and of its arrays; empty where it has neither.
 * `sourceFiles` stand in the order in which they run. (#9165) Several are analysed together, where the imports between
 * them say all that each gets of the others. A library (#8635) has none: the analysis would take it for all of
 * the program.
 */
export function programObjectFacts(
  sourceFiles: readonly ts.SourceFile[],
  input: WholeProgramInput & Pick<IrProgramSourceInput, "checker" | "joinSources" | "policy">,
  exports: ModuleExports,
  hasGlobals: boolean,
): ProgramObjectFacts {
  const { checker, policy } = input;
  const program = nativeDynamicLane(policy) ? wholeProgram(sourceFiles, input) : undefined;
  const known = program && programTypes(program, checker, exports);
  if (!known?.hasLayouts) watchers.tell(undefined);
  if (!known) return {};
  const becomesText = known.types.flow.conversions.textsOfFunctions();
  const own = new Set(ownSources(sourceFiles));
  const isOwn = (fn: ts.Node): boolean => own.has(fn.getSourceFile());
  const { builtIns } = known.types.flow;
  const intactLibraries = sourcesOfLibraries(sourceFiles).every(leavesBuiltIns);
  // The flow follows local aliases. Other realms are outside it.
  const seesBuiltIns = intactLibraries && !makesRealms(sourceFiles);
  const uses = {
    becomesText: (fn: ts.Node) => !isOwn(fn) || becomesText(fn),
    needs: realmNeeds(known.types, sourceFiles),
    keepsStringMethods: builtIns.keepsMethods("String.prototype"),
    objectMethods: {
      // Code compiled from text is outside the flow too.
      keys:
        seesBuiltIns &&
        !sourceFiles.some((file) => sourceRunsDynamicCode(file) || sourceMayWriteUnspelledMember(file)) &&
        builtIns.keepsMethods("Object") &&
        known.keepsObjectStatics,
      ownPropertyCalls:
        intactLibraries &&
        builtIns.keepsMethods("Function.prototype", ["call"]) &&
        OWN_PROPERTY_TESTS.every(
          (name) =>
            builtIns.keepsMethods("Object.prototype", [name]) &&
            builtIns.keepsMethods("Object.prototype." + name, ["call"]),
        ),
    },
    keepsConsoleMethods: seesBuiltIns && builtIns.keepsMethods("console"),
    keptMathMethods: new Set(
      seesBuiltIns ? REALM_MATH_ALGORITHMS.filter((name) => builtIns.keepsMethods("Math", [name])) : [],
    ),
  };
  if (!known.hasLayouts) return uses;
  const isVector = typedArrayVectors(checker, sourceFiles, program.entry);
  const facts = sealedFacts(known.types, isVector, input.joinSources?.replacesBody, hasGlobals);
  watchers.tell({ types: known.types, isVector, facts });
  return {
    ...uses,
    sealedFacts: facts.areWorthStructs ? facts : undefined,
    tableMemory: facts.tableMemory,
    temporaryConstructions: facts.temporaryConstructions,
  };
}

/** What the lowering needs of `facts`; the storage gets the globals of the prototypes. */
export function prepareSealedProgram(
  facts: SealedFacts,
  identity: IrPlanningIdentityContext,
  storage: SealedProgramStorage,
  {
    codeStrictness,
    numberVectors,
    resolver,
  }: Pick<ProgramDynamicContracts, "codeStrictness" | "numberVectors" | "resolver">,
): SealedProgram {
  const isStrict = (code: ts.FunctionLikeDeclaration): boolean => codeStrictness(code).functionCodeStrict === true;
  const isOperator = (call: ts.CallExpression): boolean =>
    realmMathPlan(call, (name) => resolver.foldsBuiltinMember?.(name) === true) !== undefined;
  const unitOf = unitOfMaker(identity);
  const homes = new Map<HomeOwner, ReadonlyMap<string, IrGlobalRef>>();
  const addHomes = (owner: HomeOwner, { unitId, role, ...place }: HomePlace, keys: readonly string[]): void => {
    const added = keys.flatMap((key) => {
      const home = addGlobal(unitId, { ...place, name: key, role: `${role}:${key}` }, identity, storage);
      return home ? [[key, home.binding.globalRef] as const] : [];
    });
    homes.set(owner, new Map(added));
  };
  if (!storage.sourceMapRequest) {
    for (const maker of facts.constructors) {
      const { hasOnePrototype, kept, isLiteral, ordinal, layout } = maker;
      const keys = [...(hasOnePrototype ? ["prototype"] : []), ...[...kept.keys()].map((key) => `prototype.${key}`)];
      const role = isLiteral ? "sealed-literal" : "sealed";
      addHomes(maker, { unitId: unitOf(maker), role, ordinal, span: layout.declaration }, keys);
    }
    const general = [facts, ...facts.bodies.values()].flatMap((view) => [...view.generalConstructions.values()]);
    for (const { fn } of new Set(general))
      addHomes(fn, { unitId: unitOfCode(fn, identity), role: "sealed", ordinal: 0, span: fn }, ["prototype"]);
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
  const shapes = sealedShapes(facts, unitOf, unitOfShared(identity));
  const arrayType = arrayTypes(numberVectors);
  const numbersAt = (place: ts.Node | undefined): IrType | undefined =>
    place && isFunctionPlace(place) ? arrayType(place) : undefined;
  const bodies = sealedBodies(facts, shapes, bodyIdentities(facts, identity), isStrict, isOperator, numbersAt);
  // The realm's own console ends at an object, and the program is then compiled again with the library.
  const showsStructs = libraryBringsConsole(identity.moduleInitUnitIdBySourceFile.keys());
  const sitesOf = (view: SealedView): SealedSites => sealedSites(view, shapes, sealedHomes, bodies, showsStructs);
  const sites = sitesOf(facts);
  const byText = new Map<ts.Node, SealedTextBodies>();
  for (const [callable, body] of bodies) {
    const { shared, apart } = byText.get(callable.fn) ?? { shared: undefined, apart: [] };
    const { fn, isApart, before } = callable;
    const bodyApart = (): SealedBodyApart => ({
      ...(body as SealedBodyApart),
      sites: sitesOf(facts.bodies.get(callable)!),
      before: before && bodies.get(before),
      fields: api.isClassLike(fn) ? classFields(fn, "instance") : [],
    });
    const sharedBody = (): SharedBody => ({ ...body, hasIdleObject: facts.hasIdleObject(fn) });
    byText.set(fn, isApart ? { shared, apart: [...apart, bodyApart()] } : { shared: sharedBody(), apart });
  }
  const allApart = [...byText.values()].flatMap(({ apart }) => apart);
  const derived = [...bodies.values()].filter(isDerived);
  const everySites = [sites, ...allApart.map((body) => body.sites)];
  return {
    sites,
    numberArrays: facts.arrays.exist ? numberArraysOf(shapes) : undefined,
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
 * (#9410) The unit of a declaration at the top, and (#9425) of a class member, is the code of its function object, so
 * its body is a derived one too.
 */
function bodyIdentities(
  { bodies }: SealedFacts,
  identity: IrPlanningIdentityContext,
): (callable: SealedCallable) => IrFunctionIdentity {
  const others = new Map<ts.Node, SealedCallable[]>();
  const isOther = ({ fn, isApart }: SealedCallable): boolean => isApart || !isClosure(fn);
  for (const callable of bodies.keys())
    if (isOther(callable)) others.set(callable.fn, [...(others.get(callable.fn) ?? []), callable]);
  return (callable) => {
    const parentId = unitOfCode(callable.fn, identity);
    const { displayName } = identity.unitByUnitId.get(parentId)!;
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

/** (#9690) The globals of the properties that the program uses as variables. */
function homesOfProperties(
  facts: SealedFacts,
  identity: IrPlanningIdentityContext,
  storage: SealedProgramStorage,
): ReadonlyMap<KeptProperty, KeptHome> {
  if (storage.sourceMapRequest) return new Map();
  const holdNumbers = new Map<KeptProperty, boolean>();
  for (const { keptReads, typeOf } of [facts, ...facts.bodies.values()])
    for (const [access, property] of keptReads) {
      const type = typeOf(access as Access);
      const readsNumber = type.nullable === "never" && holdsNumber(type);
      holdNumbers.set(property, readsNumber && holdNumbers.get(property) !== false);
    }
  return new Map(
    [...holdNumbers].flatMap(([property, isNumber], ordinal) => {
      const [span] = property.stores;
      const spec = { name: property.key, role: "kept-property", ordinal, span: span! };
      const home = addGlobal(unitAround(span!, identity), spec, identity, storage, isNumber ? F64 : irDynamic());
      return home ? [[property, { global: home.binding.globalRef, isNumber }] as const] : [];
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

/** The constructor or the literal that some globals belong to; `ordinal` tells apart those with one text. */
interface HomePlace extends Omit<GlobalSpec, "name"> {
  readonly unitId: IrUnitId;
}

/** Adds the global among the `var`s of the unit's source, whose module-init owns it. */
function addGlobal(
  unitId: IrUnitId,
  { name, role, ordinal, span: { pos, end } }: GlobalSpec,
  identity: Pick<IrPlanningIdentityContext, "unitByUnitId">,
  { startup, globalById }: SealedProgramStorage,
  type: IrType = irDynamic(),
): FunctionValueGlobal | undefined {
  const unit = identity.unitByUnitId.get(unitId);
  const row = startup.findIndex((plan) => plan.sourceId === unit?.sourceId);
  const plan = startup[row];
  if (!unit || !plan?.executable || !plan.unitId) return undefined;
  const fullName = `${unit.displayName}.${name}`;
  const bindingId = createIrBindingId({ ownerId: unit.id, domain: "global", role, ordinal });
  const home = moduleInitDynamicHome(plan.unitId, unit.sourceId, bindingId, fullName, { type, mutable: true });
  const binding: IrModuleInitPlan["bindings"][number] = {
    declarationOrdinal: plan.bindings.length,
    names: [fullName],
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
