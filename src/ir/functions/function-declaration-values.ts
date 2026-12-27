// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 F1b) A top-level function declaration read as a value on the Prepared path (`var g = f`, `f.x = 1`,
 * `typeof f`). The declaration's own unit stays what a call of the name reaches; the value is one closure per
 * declaration, made by its script's module-init before the first statement (GlobalDeclarationInstantiation,
 * §16.1.7: the function object exists before any code of the script runs; (#7685) for an ES module, its
 * InitializeEnvironment, §16.2.1.6.4) and kept in a dynamic home.
 * Every read of the name is that home's read, so two reads are the same value. The closure's function is a
 * trampoline that calls the declaration's unit with its own arguments and puts the result into the carrier.
 *
 * A Script must be the only startup source. In a Module graph, the first module that runs makes the function objects
 * of the modules whose functions may be read before they run themselves (#9042, an import cycle).
 * (#7363 A3) A called eval source runs only from its site, after that prologue, declares no function and stores into no
 * identifier: a text that does is no site (`literal-dynamic-code.ts`), since the write walk below sees only the declaring file. (#7354 H2) The
 * binding is writable (§9.1.1.4.18): where an identifier writes it (`preparedBindingRewritten`, which sees every write on this
 * path), the home is mutable and untagged, and a call of the name reads it: the call planner plans no direct call of a
 * reassigned declaration (`imported-functions.ts`).
 */
import { isNonPropertyIdentifier } from "../../shared/identifier-positions.js";
import { runInitializer } from "../classes/class-initializer-units.js";
import { defaultDerivedConstruction, derivedConstruction, parentSource } from "../classes/derived-constructors.js";
import { readsAmbientThisGlobal } from "../../shared/body-references-own-this.js";
import { identifierValueSymbol, ownFunctionDeclarations, ownValueDeclaration } from "../../shared/binding-writes.js";
import { isResolvedBinding, type ModuleExports } from "../modules/module-export-resolution.js";
import { isValueReference } from "../../shared/intrinsic-prototype-writes.js";
import { isInertDefaultExport } from "../modules/inert-default-export.js";
import { importMetaDeclaration } from "../modules/import-meta.js";
import { withBodyReferenceSymbol } from "../../shared/var-declaration-lists.js";
import { ts } from "../../ts-api.js";
import { IR_DYN_CALL_BOX_FN } from "../../shared/contracts/dynamic-call-helpers.js";
import { irModuleGlobalBindingId, irModuleTdzGlobalBindingId, irSourceGlobalRef } from "../abi-bindings.js";
import type { IrDirectCallSignature, IrFromAstResolver, ModuleBindingGlobal } from "../ast-lowering-plans.js";
import { takeNewTarget } from "./this-binding.js";
import { isImportMeta, isMetaPropertyName } from "../../shared/new-target-reads.js";
import { IrFunctionBuilder } from "../builder.js";
import type { IrFuncRef } from "../core/value-references.js";
import { irRuntimeFuncRef, irUnitFuncRef } from "../callable-bindings.js";
import type { IrBindingId, IrSourceId, IrUnitId } from "../identity.js";
import { liftFunction, type LiftedFunctionHost } from "./lifted-helper-function.js";
import { irDynamic, type IrClosureSignature, type IrType, type IrValueId } from "../nodes.js";
import { IrUnsupportedError } from "../outcomes.js";
import { hasCountedArguments } from "./counted-arguments.js";
import { emitFunctionObjectInit, type FunctionObjectName } from "./function-object-lowering.js";
import { isAsyncFunction, isGeneratorDeclaration } from "../async/generator-selection.js";
import { syntacticAnnotation } from "./effective-type-annotations.js";
import { materializesStableArguments } from "../analysis/ast-scope.js";
import type { IrModuleInitBindingIntent, IrModuleInitPlan } from "../program/startup.js";
import type { IrPlanningDiagnosticOwner, IrPlanningIdentityContext } from "../planning-identity.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";
import { irTypeIsBoolean } from "../core/types.js";
import {
  callReadsBinding,
  declarationsStoreInto,
  preparedBindingRewritten,
} from "../modules/module-binding-script-var.js";
import { hasUndefinedReceiver } from "./receiverless-calls.js";
import { liveFunctionDeclaration } from "../modules/script-function-bindings.js";
import { annexBDeclaringRange } from "../../shared/annexb-block-functions.js";
import { primitiveSignature } from "../../frontend/function-export-signature.js";
import { findConstructorImplementation, isClassDefinition, type ClassPlacement } from "../../shared/class-syntax.js";
import { functionInstanceName } from "../../shared/named-evaluation.js";
import { REALM_TYPE_ERROR } from "../program/dynamic-realm-calls.js";
import { emitThrowTypeErrorIf } from "../realm/throw-type-error.js";
import { opensVarScope, type VarScope } from "../../shared/var-scopes.js";

const DYNAMIC: IrType = Object.freeze({ kind: "dynamic" });

export type FunctionLocalDeclaration = ts.FunctionDeclaration & { readonly body: ts.FunctionBody };

/**
 * (#7354 L0c) A function declaration with a body inside a function, not a script's: on the Prepared lane it is a
 * function value its function makes at entry (from-ast hoists one that has a `dynamicClosureSignature`), so the program
 * may create function objects.
 */
export function isFunctionLocalDeclaration(node: ts.Node): node is FunctionLocalDeclaration {
  return ts.isFunctionDeclaration(node) && node.body !== undefined && !ts.isSourceFile(node.parent);
}

/** The function or static block `node` is declared in, if any. */
export const enclosingFunction = (node: ts.Node): VarScope | undefined => ts.findAncestor(node.parent, opensVarScope);

/** The body of the function or static block `node` is declared in, if any. */
export function enclosingFunctionBody(node: ts.Node): ts.Node | undefined {
  return enclosingFunction(node)?.body;
}

/** (#7829) A program's carrier-export projection (`exportCarrierProjection`), of the exports of its entry. */
export interface CarrierExportProgram {
  readonly entrySource?: ts.SourceFile;
  readonly exportCarrierProjection?: "standalone-native";
}

/**
 * (#8050) Whether a declaration's `export` leaves the program. Only the entry's exports become the module's exports;
 * another source's `export` only lets a sibling import it (internal linkage). An input that names no entry
 * (`DynamicSourceInput.entrySource` is optional) keeps the old answer: every export leaves.
 */
export function exportLeavesProgram(declaration: ts.Declaration, program: CarrierExportProgram | undefined): boolean {
  return program?.entrySource === undefined || declaration.getSourceFile() === program.entrySource;
}

/** (#7829) Whether an export of `declaration` leaves the program as a global of the dynamic carrier. */
export function exportsCarriers(declaration: ts.Declaration, program: CarrierExportProgram | undefined): boolean {
  return (
    program?.exportCarrierProjection === "standalone-native" && declaration.getSourceFile() === program.entrySource
  );
}

/**
 * (#7829, #7833) Whether the program's export of a function declaration is its function value: under the
 * carrier-export projection, an entry declaration without a primitive signature (`primitiveSignature`), which
 * no function export presents. Its export is its home, a global of the dynamic carrier. A declaration with one keeps its
 * direct function export, (#8900) and so does an async function with a written result, on either backend: a call from the
 * host has the typed contract, which answers no promise object a home could carry.
 */
export function exportsAsValue(
  checker: ts.TypeChecker,
  declaration: ts.FunctionDeclaration,
  program: CarrierExportProgram | undefined,
): boolean {
  if (!exportsCarriers(declaration, program)) return false;
  // (#9735) No host takes the promise of an async function without a written result.
  if (isAsyncFunction(declaration)) return syntacticAnnotation(declaration) === undefined;
  return primitiveSignature(checker, declaration) === undefined;
}

/**
 * (#7840) A top-level declaration whose binding holds its value in a home: a function declaration read as a value, or
 * a class declaration, or (#8093) an `export default <expression>` that another module reads or that is not inert, whose
 * binding is `*default*`, or (#8162) a module whose namespace is read as an object (`module-namespace-objects.ts`), or
 * (#8990) a module's first `import.meta`, for the object they all answer (`import-meta.ts`), or (#9209) a module's end,
 * for its evaluation in a graph where modules await (`async-module-evaluation.ts`).
 */
export type ValueDeclaration =
  | ts.FunctionDeclaration
  | ts.ClassDeclaration
  | ts.ExportAssignment
  | ts.SourceFile
  | ts.MetaProperty
  | ts.EndOfFileToken;

/** (#7840) A top-level class declaration with code: its binding holds its constructor's function object. */
export function isClassValueDeclaration(node: ts.Node): node is ts.ClassDeclaration {
  return isClassDefinition(node) && ts.isClassDeclaration(node);
}

/**
 * (#7833) A declaration's binding: its name, or for an anonymous `export default function` or class (and (#8093) an
 * `export default <expression>`) the module's `*default*` binding (§16.2.1.6.4), or (#8162) a module's `*namespace*`
 * or (#8990) `*import.meta*` or (#9209) `*evaluation*` one, which no source name can spell.
 */
export function valueBindingName(declaration: ValueDeclaration): string {
  if (isImportMeta(declaration)) return "*import.meta*";
  if (declaration.kind === ts.SyntaxKind.EndOfFileToken) return "*evaluation*";
  return ts.isSourceFile(declaration) ? "*namespace*" : (declaration.name?.text ?? "*default*");
}

/** A declaration's function name, which a refusal shows: an anonymous `export default function`'s is `default`. */
export function functionName(declaration: ts.FunctionDeclaration): string {
  return declaration.name?.text ?? "default";
}

/** What {@link declarationsReadAsValues} asks about the declarations of one part of the program (`programParts`). */
export interface DeclarationValueFacts {
  /** The declarations some call of the part names (`declarationsCalledByName`). */
  readonly calledByName: ReadonlySet<ts.Node>;
  readonly moduleExports: ModuleExports;
  readonly isStrict: (declaration: ts.FunctionDeclaration) => boolean;
  /** The declaration's parameters let it have a home where none is required. */
  readonly canHaveHome: (declaration: ts.FunctionDeclaration) => boolean;
  readonly exportedAsValue: (declaration: ts.FunctionDeclaration) => boolean;
  /** (#8897) The Script functions whose binding is their property of the global object. */
  readonly globalProperties: ReadonlySet<ts.FunctionDeclaration>;
  /** The modules whose namespace object an `import()` answers. */
  readonly namespaces: ReadonlySet<ts.SourceFile>;
  /** (#9209) The modules whose evaluation the run time orders. */
  readonly evaluated: ReadonlySet<ts.SourceFile>;
}

/**
 * Top-level function declarations read as values at startup. A sole Script also includes Annex B block-function writes.
 * A function's call is no value read: it stays the declaration's direct call; (#8532) one whose arguments are counted at run time
 * takes the value where the declaration can have a home. (#7844) A class's call is a read, since a class has no direct
 * call. (#7354 C2) `new`'s constructor is one: [[Construct]] takes the function object, its `prototype` included.
 * (#7829) So is an exported declaration, which a local `export { … }` list names or (#7833)
 * an `export` modifier marks (`export default function` included), whose export is its value (`exportedAsValue`:
 * `exportsAsValue`). Its export has no other presentation, so a home its contract cannot have refuses by name
 * (`declarationValues`), not by its export's join. (#7737) A declaration that reads its own receiver and is called by
 * name (`calledByName`), in a Script, its certified dynamic sources or (#8813) a module, needs its value too: the
 * dispatcher binds `this` for that call (OrdinaryCallBindThis), which a direct call does not (`bindsReceiver`). (#8038)
 * So does a generator: each of its calls reads its function object's `prototype` (`ownFunctionObject` in from-ast), and
 * (#8151) so may one whose entry builds its arguments object, whose `callee` it is. (#8093) In a Module graph, so does an
 * `export default <expression>` that an importer reads or (#8974) whose evaluation can be observed. (#8162) So does a
 * module whose namespace is read as an object, which reads every binding it exports. (#8300) A Script's name reads its
 * live declaration (the last of the name). A call that reads its binding (`callReadsBinding`) reads the home: it has no
 * direct call. (#8894) So is the namespace of each module of `namespaces`, which an `import()` answers, and (#8990) the
 * `import.meta` of a module that names it.
 */
export function declarationsReadAsValues(
  checker: ts.TypeChecker,
  startupSources: readonly ts.SourceFile[],
  {
    calledByName,
    moduleExports,
    isStrict,
    canHaveHome,
    exportedAsValue,
    globalProperties,
    namespaces,
    evaluated,
  }: DeclarationValueFacts,
): readonly ValueDeclaration[] {
  const multiple = startupSources.length > 1;
  const modules = startupSources.every(ts.isExternalModule);
  if (multiple && !modules) return [];
  // (#8151) An entry that builds its arguments object reads its function object, the object's `callee`. Its home is
  // optional: a declaration that could have none (`declarationValues` would refuse it) keeps its body's refusal.
  const buildsArgumentsWithHome = (declaration: ts.FunctionDeclaration): boolean =>
    materializesStableArguments(declaration, true) &&
    canHaveHome(declaration) &&
    !hasSecondDeclaration(checker, declaration);
  const read = new Set<ts.Declaration>(startupSources.filter((source) => namespaces.has(source)));
  const called = new Set<ts.Declaration>();
  const calledWithSpread = new Set<ts.Declaration>();
  const exported = new Set<ts.Declaration>();
  const visit = (node: ts.Node): void => {
    if (
      ((ts.isFunctionDeclaration(node) && node.body) || isClassValueDeclaration(node)) &&
      ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export
    )
      exported.add(node);
    else if (ts.isExportSpecifier(node) && !node.parent.parent.moduleSpecifier) {
      const declaration = checker.getExportSpecifierLocalTargetSymbol(node)?.valueDeclaration;
      if (declaration) exported.add(declaration);
    } else if (ts.isIdentifier(node) && (readsValue(node) || isCallee(node))) {
      // Script properties can name global functions. Modules resolve namespace members separately below.
      if (!modules || (isNonPropertyIdentifier(node) && isValueReference(node) && !ts.isImportSpecifier(node.parent))) {
        // (#8135) Under a `with`, a name is resolved when it runs, and a call gets its callee's value from the
        // Reference: no direct call.
        const withSymbol = withBodyReferenceSymbol(node, checker);
        const symbol = withSymbol ?? identifierValueSymbol(checker, node);
        const imported = modules && symbol && (symbol.flags & ts.SymbolFlags.Alias) !== 0;
        const value = imported ? moduleExports.importedDeclaration(symbol) : symbol && ownValueDeclaration(symbol);
        const fn = value && ts.isFunctionDeclaration(value) ? liveFunctionDeclaration(value) : undefined;
        const declaration = fn ?? value;
        const callee = isCallee(node) && withSymbol === undefined && !(fn && callReadsBinding(checker, fn));
        if (declaration && ts.isSourceFile(declaration) && !moduleExports.readsNamespaceObject(node)) return;
        if (declaration) (callee ? called : read).add(declaration);
        if (declaration && callee && !hasCountedArguments(node.parent as ts.CallExpression))
          calledWithSpread.add(declaration);
      }
    }
    // (#8093) `ns.x` of a namespace import reads (or, as a callee, calls) the binding its export resolves to.
    if (modules && ts.isPropertyAccessExpression(node)) {
      const member = moduleExports.namespaceMember(node);
      if (member && isResolvedBinding(member)) (isCallee(node) ? called : read).add(member);
    }
    ts.forEachChild(node, visit);
  };
  startupSources.forEach(visit);
  // The set grows while it is walked: an exported namespace is read as an object too.
  for (const module of read)
    if (ts.isSourceFile(module))
      for (const name of moduleExports.exportedNames(module)) {
        const exported = moduleExports.resolve(module, name);
        if (isResolvedBinding(exported)) read.add(exported);
      }
  // The declaration has a home whatever its receiver is.
  const hasOwnHome = (declaration: ts.FunctionDeclaration): boolean =>
    (!multiple || canHaveHome(declaration)) &&
    (read.has(declaration) ||
      globalProperties.has(declaration) ||
      isGeneratorDeclaration(declaration) ||
      (declaration.name !== undefined &&
        (declarationsStoreInto(declaration.name) ||
          buildsArgumentsWithHome(declaration) ||
          (calledWithSpread.has(declaration) &&
            canHaveHome(declaration) &&
            !hasSecondDeclaration(checker, declaration)))) ||
      (exported.has(declaration) && exportedAsValue(declaration)));
  // (#8813) A call by name needs the dispatcher to bind the declaration's `this`. A nested one always has a value.
  const bindsReceiver = (node: ts.Node): node is ts.FunctionDeclaration =>
    ts.isFunctionDeclaration(node) &&
    ts.isSourceFile(node.parent) &&
    calledByName.has(node) &&
    readsAmbientThisGlobal(node) &&
    !hasUndefinedReceiver(node, isStrict(node));
  // In a module such a home is optional, and each such declaration or none has one: with one the program holds
  // function values, and then a direct call of another refuses.
  const bindsReceivers =
    !modules || [...calledByName].every((node) => !bindsReceiver(node) || canHaveHome(node) || hasOwnHome(node));
  // (#7372 2a-3, #8300) A declaration that stores into the binding (an Annex B block function, an initialized `var`)
  // needs the home it stores into.
  // (#7840) A read class is too: nothing calls a class's constructor but through its value. (#7844) So is a called
  // one: a class has no direct call, and its value's [[Call]] throws. (#8825) So is an exported one. Its statement, not
  // the prologue, initializes its home, so any module may own one: a read before that is a ReferenceError.
  return startupSources.flatMap((source) => {
    const declarations = source.statements.filter(
      (statement): statement is Extract<ValueDeclaration, ts.Statement> =>
        (isClassValueDeclaration(statement) &&
          (read.has(statement) || called.has(statement) || exported.has(statement))) ||
        (modules &&
          ts.isExportAssignment(statement) &&
          !statement.isExportEquals &&
          (read.has(statement) || called.has(statement) || !isInertDefaultExport(checker, moduleExports, statement))) ||
        (ts.isFunctionDeclaration(statement) &&
          liveFunctionDeclaration(statement) === statement &&
          (hasOwnHome(statement) || (bindsReceivers && bindsReceiver(statement)))),
    );
    const importMeta = importMetaDeclaration(source);
    return [
      ...declarations,
      ...(read.has(source) ? [source] : []),
      ...(importMeta ? [importMeta] : []),
      ...(evaluated.has(source) ? [source.endOfFileToken as ts.EndOfFileToken] : []),
    ];
  });
}

/**
 * Whether `identifier` reads its binding's value: not the declaration's own name, not a call's callee (the direct
 * call), not a meta property's name (`new.target`), and not an export specifier (`export { f }` names the unit, the
 * export join's question).
 */
function readsValue(identifier: ts.Identifier): boolean {
  const { parent } = identifier;
  return !(
    ((ts.isFunctionDeclaration(parent) || ts.isClassDeclaration(parent)) && parent.name === identifier) ||
    isCallee(identifier) ||
    isMetaPropertyName(identifier) ||
    ts.isExportSpecifier(parent)
  );
}

/** (#8587) The callee of `f?.()` is read as a value first, to be tested. */
const isCallee = (callee: ts.Expression): boolean =>
  ts.isCallExpression(callee.parent) && callee.parent.expression === callee && !callee.parent.questionDotToken;

/**
 * The startup bindings of the homes, numbered after the script's declarations (`firstOrdinal`). A function
 * declaration's is `var`-like: mutable and set at instantiation (the module-init stores the value before any other
 * code). (#7840) A class's is declared as its home is built: initialized where its statement runs (§15.7.15
 * InitializeBoundName), with a TDZ slot where a read may precede that (#8825, `class-binding-reads.ts`). It is
 * listed as not mutable: this plan has no checker, and {@link declarationValues} finds the writes (#9182). (#8093) A
 * `*default*` binding is initialized at its statement too, and no identifier writes it; (#8569) it has a TDZ slot, since
 * a module that imports itself may read it before. (#8894) So has the namespace of a module that an `import()` runs: the
 * slot tells whether it has run, and (#9209) a module's evaluation, whose slot holds its state.
 */
export function declarationValueBindings(
  sourceFile: ts.SourceFile,
  sourceId: IrSourceId,
  declarations: readonly ValueDeclaration[],
  firstOrdinal: number,
  needsTdzSlot: (declaration: ts.ClassDeclaration | ts.SourceFile) => boolean = () => false,
): IrModuleInitBindingIntent[] {
  return declarations.map((declaration, index) => {
    const ordinal = firstOrdinal + index;
    const lexical = !ts.isFunctionDeclaration(declaration);
    const hasTdzSlot =
      ts.isExportAssignment(declaration) ||
      declaration.kind === ts.SyntaxKind.EndOfFileToken ||
      ((ts.isClassDeclaration(declaration) || ts.isSourceFile(declaration)) && needsTdzSlot(declaration));
    return Object.freeze({
      declarationOrdinal: ordinal,
      names: Object.freeze([valueBindingName(declaration)]),
      declarationKind: lexical ? ("const" as const) : ("var" as const),
      mutable: !lexical,
      initialization: lexical ? ("tdz" as const) : ("undefined-at-instantiation" as const),
      globalBindingId: irModuleGlobalBindingId(sourceId, ordinal),
      tdzBindingId: hasTdzSlot ? irModuleTdzGlobalBindingId(sourceId, ordinal) : null,
      start: declaration.getStart(sourceFile),
      end: declaration.end,
    });
  });
}

/** The binding of a declaration the global object's property holds: it has no global of its own. */
export const globalObjectBinding = (binding: IrModuleInitBindingIntent): IrModuleInitBindingIntent =>
  Object.freeze({ ...binding, objectProperty: true as const, globalBindingId: null });

/** (#8897) The bindings of the function declarations of `values` that are the global object's properties (`owns`). */
export function globalFunctionBindings(
  sourceFile: ts.SourceFile,
  sourceId: IrSourceId,
  values: readonly ValueDeclaration[],
  firstOrdinal: number,
  owns: ((declaration: ts.FunctionDeclaration) => boolean) | undefined,
): IrModuleInitBindingIntent[] {
  if (!owns) return [];
  const functions = values.filter(ts.isFunctionDeclaration).filter(owns);
  return declarationValueBindings(sourceFile, sourceId, functions, firstOrdinal).map(globalObjectBinding);
}

/**
 * (#7840) What a function object calls, the one shape every source callable's value takes: the source it is made of
 * (a function declaration, a class method, or a class, the function object of its constructor), the unit its
 * trampoline calls with its own arguments, that unit's contract, and the trampoline's name. A class whose constructor
 * has no code calls no unit: its [[Construct]] answers the new object (§10.2.2 step 10), so the trampoline answers
 * `undefined`. (#7844) A unit whose contract leads with `new.target` (`leadingNewTarget`) gets the trampoline's take.
 * (#8336) A class with fields also has the units that define them, `initializers` (`class-initializers.ts`).
 */
export interface SourceCallableUnit {
  readonly declaration:
    | ts.FunctionDeclaration
    | ts.MethodDeclaration
    | ts.AccessorDeclaration
    | ts.ConstructorDeclaration
    | ts.ClassLikeDeclaration;
  readonly unit: { readonly id: IrUnitId; readonly name: string } | undefined;
  readonly contract: UnitContract;
  readonly initializers?: Partial<Record<ClassPlacement, IrFuncRef>>;
  readonly label: string;
}

/** The part of a unit's direct-call signature a function object's trampoline calls it with. */
type UnitContract = Pick<
  IrDirectCallSignature,
  "params" | "returnType" | "leadingNewTarget" | "leadingFunctionObject" | "leadingDerivedFrame" | "leadingClassRecord"
>;
const NO_UNIT: UnitContract = Object.freeze({ params: [], returnType: null });

/** One function declaration's value: its unit, the unit's contract, and its home. */
export interface FunctionDeclarationValue extends SourceCallableUnit {
  readonly declaration: ts.FunctionDeclaration;
  readonly home: ModuleBindingGlobal;
}

/** One declaration's home, and for a function declaration what its value calls. */
export type DeclarationValue =
  | (FunctionDeclarationValue & { readonly global: FunctionValueGlobal })
  | {
      readonly declaration: Exclude<ValueDeclaration, ts.FunctionDeclaration>;
      readonly home: ModuleBindingGlobal;
      readonly global: FunctionValueGlobal;
    };

export function isFunctionDeclarationValue(
  value: DeclarationValue,
): value is DeclarationValue & FunctionDeclarationValue {
  return ts.isFunctionDeclaration(value.declaration);
}

type UnitContracts = ReadonlyMap<IrUnitId, UnitContract>;

/**
 * The callable's unit: a declaration's or a method's own, a class's its constructor's; (#8329) none for a member of a
 * nested class, which is no unit of its own (`class-values.ts` makes its closure). A function declaration's contract
 * the trampoline cannot carry (a typed parameter) refuses by name; a class member's is all-dynamic.
 */
export function sourceCallableUnit(
  identity: Pick<
    IrPlanningIdentityContext,
    "unitIdByDeclaration" | "terminalByUnitId" | "classInitializersByDeclaration"
  >,
  signatures: UnitContracts,
  declaration: SourceCallableUnit["declaration"],
): SourceCallableUnit {
  const code = ts.isClassLike(declaration) ? findConstructorImplementation(declaration) : declaration;
  // A member closure's code has no unit (`isMemberClosure`).
  const unitId = code && identity.unitIdByDeclaration.get(code);
  const terminal = unitId === undefined ? undefined : identity.terminalByUnitId.get(unitId);
  const unit = terminal && { id: terminal.id, name: terminal.displayName };
  const contract = unit ? signatures.get(unit.id)! : NO_UNIT;
  if (ts.isFunctionDeclaration(declaration) && contract.params.some((type) => type.kind !== "dynamic"))
    refuse(declaration, "has a typed parameter");
  const own = declaration.name?.getText() ?? "class";
  const label = ts.isFunctionDeclaration(declaration)
    ? valueBindingName(declaration)
    : (unit?.name ?? (ts.isClassLike(declaration) ? `${own}_new` : own));
  const initializers = identity.classInitializersByDeclaration.get(declaration);
  const initializer = (placement: ClassPlacement) => {
    const id = initializers?.[placement];
    return id && irUnitFuncRef({ unitId: id, name: identity.terminalByUnitId.get(id)!.displayName });
  };
  return {
    declaration,
    unit,
    contract,
    label,
    ...(initializers && { initializers: { instance: initializer("instance"), static: initializer("static") } }),
  };
}

/** A home as the source producer lists its globals. */
export interface FunctionValueGlobal {
  readonly binding: ModuleBindingGlobal;
  readonly identity: {
    readonly ownerUnitId: IrUnitId;
    readonly storageOwnerUnitId: IrUnitId;
    readonly sourceId: IrSourceId;
    readonly mutable: boolean;
  };
}

/**
 * Each declaration's home on the startup binding its script's plan holds for it, and a function declaration's value.
 * A function name with a second declaration (an ES module's, an early error), or a unit whose contract the trampoline
 * cannot carry, refuses by name, owned by the declaration's unit (`diagnostic`). (#8300) A Script's redeclared name
 * has one home, its live declaration's. (#7840) A class binding holds its function object from its statement on, (#9182)
 * until an identifier writes it, and (#8093) a `*default*` binding the value of its `export default` expression.
 */
export function declarationValues(
  checker: ts.TypeChecker,
  declarations: readonly ValueDeclaration[],
  startup: readonly IrModuleInitPlan[],
  identity: Parameters<typeof sourceCallableUnit>[0] & Pick<IrPlanningIdentityContext, "sourceIdBySourceFile">,
  signatures: UnitContracts,
  diagnostic: IrPlanningDiagnosticOwner,
): readonly DeclarationValue[] {
  return declarations.map((declaration) => {
    const name = valueBindingName(declaration);
    const sourceId = identity.sourceIdBySourceFile.get(declaration.getSourceFile());
    const plan = startup.find((row) => row.sourceId === sourceId)!;
    const binding = plan.bindings.find((row) => row.names[0] === name && row.start === declaration.getStart())!;
    const own =
      ts.isFunctionDeclaration(declaration) || ts.isClassDeclaration(declaration) ? declaration.name : undefined;
    const rewritten = own !== undefined && preparedBindingRewritten(checker, own);
    const type = irDynamic(own !== undefined && !rewritten ? JS_TAG_IDS.Function : undefined);
    if (!ts.isFunctionDeclaration(declaration)) {
      if (plan.unitId === null)
        throw new IrUnsupportedError(
          "type-resolution-unsupported",
          "build",
          `the ${name.replaceAll("*", "")} object of a module that runs no top-level code (#8162)`,
        );
      const global = moduleInitDynamicHome(plan.unitId, plan.sourceId, binding.globalBindingId!, name, {
        type,
        mutable: rewritten,
        tdzBindingId: binding.tdzBindingId,
      });
      return { declaration, home: global.binding, global };
    }
    diagnostic.active = identity.unitIdByDeclaration.get(declaration)!;
    if (hasSecondDeclaration(checker, declaration)) refuse(declaration, "has a second declaration");
    const unit = sourceCallableUnit(identity, signatures, declaration);
    // A script without top-level code has no module-init to make the value: nothing of it runs.
    const moduleInit =
      plan.unitId ??
      refuse(
        declaration,
        `is in a ${ts.isExternalModule(declaration.getSourceFile()) ? "module" : "script"} that runs no top-level code`,
      );
    const global = moduleInitDynamicHome(moduleInit, plan.sourceId, binding.globalBindingId!, name, {
      type,
      mutable: rewritten,
    });
    return { ...unit, declaration, home: global.binding, global };
  });
}

/**
 * Another function declaration shares this one's binding, so its home has no single body. A JS symbol also lists the
 * member stores of its function (`f.x = 1`), which declare no binding. (#7372 2a-3) An Annex B block function the
 * checker binds to the file is no second declaration: it has its own block binding and writes this home
 * (`annexb-block-function-values.ts`). (#8300) Nor is a Script declaration its live one supersedes. (#7833) An
 * anonymous `export default function` is its binding's only declaration, and no identifier writes the binding.
 */
function hasSecondDeclaration(checker: ts.TypeChecker, declaration: ts.FunctionDeclaration): boolean {
  if (!declaration.name) return false;
  const declarations = ownFunctionDeclarations(checker.getSymbolAtLocation(declaration.name)!);
  return (
    declarations.filter((other) => annexBDeclaringRange(other) === null && liveFunctionDeclaration(other) === other)
      .length > 1
  );
}

/**
 * A home in the dynamic carrier: a module-init global named `adapterName` (the key its storage is found by), owned
 * and stored by the module-init. (#7372 2a) The var binding of an Annex B block function is built the same way.
 */
export function moduleInitDynamicHome(
  moduleInit: IrUnitId,
  sourceId: IrSourceId,
  bindingId: IrBindingId,
  adapterName: string,
  {
    type,
    mutable,
    tdzBindingId = null,
  }: { readonly type: IrType; readonly mutable: boolean; readonly tdzBindingId?: IrBindingId | null },
): FunctionValueGlobal {
  const tdzGlobalName = tdzBindingId === null ? null : `${adapterName}$tdz`;
  const binding: ModuleBindingGlobal = {
    ownerUnitId: moduleInit,
    globalRef: irSourceGlobalRef(bindingId, adapterName),
    tdzGlobalRef: tdzBindingId === null ? null : irSourceGlobalRef(tdzBindingId, tdzGlobalName!),
    globalName: adapterName,
    tdzGlobalName,
    type,
  };
  return { binding, identity: { ownerUnitId: moduleInit, storageOwnerUnitId: moduleInit, sourceId, mutable } };
}

function refuse(declaration: ts.FunctionDeclaration, why: string): never {
  throw new IrUnsupportedError(
    "type-resolution-unsupported",
    "build",
    `function declaration '${functionName(declaration)}' read as a value ${why}`,
  );
}

/** The slice of the module-init lowering context the values are made in. */
export interface FunctionValueHost extends LiftedFunctionHost {
  readonly builder: IrFunctionBuilder;
  /** (#7489) The program's code strictness, for a function object's own `caller` (`emitFunctionObjectInit`). */
  readonly resolver?: Parameters<typeof emitFunctionObjectInit>[3] & Pick<IrFromAstResolver, "changesPrototypes">;
}

/** The module-init prologue: each declaration's closure, stored in its home and handed to `store`. */
export function emitFunctionDeclarationValues(
  cx: FunctionValueHost,
  values: readonly FunctionDeclarationValue[],
  store: (declaration: FunctionDeclarationValue["declaration"], object: IrValueId) => void,
): void {
  for (const value of values) {
    const object = emitSourceCallableObject(cx, value);
    cx.builder.emitGlobalSet(value.home.globalRef, object);
    store(value.declaration, object);
  }
}

/**
 * What a function object's trampoline holds, in this order: (#8167) a derived class's heritage, (#8356) the class's
 * record, (#8385) which a member's holds where its code takes it, (#8329) the closure of the callable's code where that is no unit, which has the contract a unit would have,
 * and (#8336) the closure of the instance initializer [[Construct]] runs.
 */
const HELD = ["heritage", "record", "code", "initializer"] as const;
type HeldRole = (typeof HELD)[number];
export type SourceCallableCaptures = { readonly [Role in HeldRole]?: IrValueId };

/**
 * A fresh function object of the callable, as a dynamic value: a closure of its trampoline, made a function object
 * (`emitFunctionObjectInit`, named `name` when given). (#7487) A literal `Function` site makes one per evaluation;
 * (#7840) a class definition one for its constructor and one per method, the first with what its constructions read.
 */
export function emitSourceCallableObject(
  cx: FunctionValueHost,
  unit: SourceCallableUnit,
  name?: FunctionObjectName,
  held: SourceCallableCaptures = {},
): IrValueId {
  const signature: IrClosureSignature = { params: unit.contract.params, returnType: DYNAMIC };
  const roles = HELD.filter((role) => held[role] !== undefined);
  const captures = roles.map((role) => held[role]!);
  const captureTypes = captures.map((capture) => cx.builder.typeOf(capture));
  const trampoline = liftTrampoline(cx, unit, signature, roles, captureTypes);
  const closure = cx.builder.emitClosureNew(trampoline, signature, captureTypes, captures);
  emitFunctionObjectInit(cx.builder, closure, unit.declaration, cx.resolver, name);
  return dynamicFunctionObject(cx.builder, closure, signature);
}

/** The function object `closure` is, as a dynamic value: (#8124) also a generator's, which `gen.start` reads. */
export function dynamicFunctionObject(
  builder: IrFunctionBuilder,
  closure: IrValueId,
  signature: IrClosureSignature,
): IrValueId {
  const callable = builder.emitCallablePack(closure, signature);
  return builder.emitCall(irRuntimeFuncRef(IR_DYN_CALL_BOX_FN), [callable], irDynamic())!;
}

/**
 * `(__self, ...args) => carrier(code(...args))`: a derived function of the lowering unit, whose `code` is the
 * callable's unit or (#8329) the closure it holds. (#7844) A class's trampoline, and an observer declaration's, first
 * takes [[Construct]]'s record (`takeNewTarget`): a class throws without one (`throwUnlessConstructed`), and code that
 * leads with `new.target` receives it. (#8124) Code that leads with its function object (a generator method) receives
 * `__self`; (#8385) code that leads with its class's record, the one it holds. (#8167) A derived class's runs its [[Construct]] over the heritage it holds (`derived-constructors.ts`).
 * (#8336) As a class's [[Construct]] it runs the instance initializer too, a unit or a closure it holds: on a base
 * class's receiver before the constructor's code, on the answer of an implicit constructor's `super(...args)`; an
 * explicit derived constructor runs it itself (`derivedSuperCall`).
 */
function liftTrampoline(
  cx: FunctionValueHost,
  value: SourceCallableUnit,
  signature: IrClosureSignature,
  roles: readonly HeldRole[],
  captureTypes: readonly IrType[],
) {
  const { declaration, contract } = value;
  const parameters = contract.params.map((type, index) => [`a${index}`, type] as const);
  const fill = (builder: IrFunctionBuilder, args: readonly IrValueId[], self?: IrValueId) => {
    const newTarget =
      ts.isClassLike(declaration) || contract.leadingNewTarget ? takeNewTarget(builder, self!) : undefined;
    if (ts.isClassLike(declaration)) throwUnlessConstructed(builder, newTarget!, declaration);
    const held = (role: HeldRole) => {
      const index = roles.indexOf(role);
      return index < 0 ? undefined : builder.emitClosureCap(self!, index, captureTypes[index]!);
    };
    const heritage = held("heritage");
    const functionObject = () => dynamicFunctionObject(builder, self!, signature);
    const source = heritage !== undefined ? parentSource(heritage, functionObject, cx.resolver) : undefined;
    const record = held("record");
    const initializer = value.initializers?.instance ?? held("initializer");
    const initialize = (instance: IrValueId) =>
      initializer !== undefined && runInitializer(builder, initializer, instance, record);
    if (initializer !== undefined && source === undefined) initialize(builder.emitDynCurrentThis(true));
    if (!value.unit && !roles.includes("code")) {
      if (source === undefined) return [builder.emitDynUndefined()];
      const instance = defaultDerivedConstruction(builder, source, newTarget!, cx.resolver);
      initialize(instance);
      return [instance];
    }
    const { unit } = value;
    const run = (operands: readonly IrValueId[]) =>
      unit
        ? builder.emitCall(irUnitFuncRef({ unitId: unit.id, name: unit.name }), operands, contract.returnType)
        : builder.emitClosureCall(held("code")!, operands, contract.returnType);
    const call = (environment: readonly IrValueId[]) => {
      const leading = [
        ...environment,
        ...(contract.leadingClassRecord ? [record!] : []),
        ...(contract.leadingFunctionObject ? [functionObject()] : []),
      ];
      return boxIntoCarrier(builder, run([...leading, ...args]), contract.returnType);
    };
    if (source !== undefined)
      return [derivedConstruction(builder, contract.leadingDerivedFrame!, source, newTarget!, call)];
    return [call(contract.leadingNewTarget ? [newTarget!] : [])];
  };
  return liftFunction(cx, `${value.label}__value`, parameters, [DYNAMIC], fill, signature, captureTypes);
}

/**
 * (#7844) A class constructor's [[Call]] throws a TypeError (§10.2.1 step 2): its trampoline's take of [[Construct]]'s
 * record (`newTarget`) is `undefined`, before any argument is used. The message names the class as its `name` property
 * does (NamedEvaluation included).
 */
function throwUnlessConstructed(builder: IrFunctionBuilder, newTarget: IrValueId, node: ts.ClassLikeDeclaration): void {
  const message = `Class constructor ${functionInstanceName(node) ?? ""} cannot be invoked without 'new'`;
  emitThrowTypeErrorIf(builder, builder.emitTagTest(newTarget, JS_TAG_IDS.Undefined), message, REALM_TYPE_ERROR);
}

/**
 * The result into the carrier: a void result is `undefined`; any other is boxed, a Boolean under its tag, and the
 * box arm admits it as the kind `carrierKindOf` gives its type, or refuses it by name.
 */
export function boxIntoCarrier(builder: IrFunctionBuilder, result: IrValueId | null, type: IrType | null): IrValueId {
  if (result === null || type === null) return builder.emitDynUndefined();
  if (type.kind === "dynamic") return result;
  return builder.emitBox(result, irDynamic(irTypeIsBoolean(type) ? JS_TAG_IDS.Boolean : undefined));
}
