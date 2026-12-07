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
 * A Script must be the only startup source. In a Module graph, a dependency-free module initializes its declarations
 * before an importer can read them; the declaring source owns the home. (#7363 A3) A called eval source
 * runs only from its site, after that prologue, declares no function and stores into no identifier: a text that does
 * is no site (`literal-dynamic-code.ts`), since the write walk below sees only the declaring file. (#7354 H2) The
 * binding is writable (§9.1.1.4.18): where an identifier writes it (`preparedBindingRewritten`, which sees every write on this
 * path), the home is mutable and untagged, and a call of the name reads it: the call planner plans no direct call of a
 * reassigned declaration (`imported-functions.ts`).
 */
import { identifierValueSymbol } from "../shared/binding-writes.js";
import { isValueReference } from "../shared/intrinsic-prototype-writes.js";
import { isLeafModule } from "./module-init-vars.js";
import { ts } from "../ts-api.js";
import { IR_DYN_CALL_BOX_FN } from "../shared/contracts/dynamic-call-helpers.js";
import { irModuleGlobalBindingId, irSourceGlobalRef } from "./abi-bindings.js";
import type { IrDirectCallSignature, ModuleBindingGlobal } from "./ast-lowering-plans.js";
import { takeNewTarget } from "./this-binding.js";
import { isMetaPropertyName } from "../shared/new-target-reads.js";
import { IrFunctionBuilder } from "./builder.js";
import { irRuntimeFuncRef, irUnitFuncRef } from "./callable-bindings.js";
import type { IrBindingId, IrSourceId, IrUnitId } from "./identity.js";
import { liftFunction, type LiftedFunctionHost } from "./lifted-helper-function.js";
import { irDynamic, type IrClosureSignature, type IrType, type IrValueId } from "./nodes.js";
import { IrUnsupportedError } from "./outcomes.js";
import { emitFunctionObjectInit } from "./function-object-lowering.js";
import type { IrModuleInitBindingIntent, IrModuleInitPlan } from "./program/startup.js";
import type { IrPlanningDiagnosticOwner, IrPlanningIdentityContext } from "./planning-identity.js";
import { JS_TAG_IDS } from "./runtime/js-tag-domain.js";
import { irTypeIsBoolean } from "./boolean-brand.js";
import { preparedBindingRewritten } from "./module-binding-script-var.js";
import { annexBDeclaringRange, annexBWritesScriptBinding } from "../shared/annexb-block-functions.js";
import { primitiveSignature } from "../frontend/function-export-signature.js";
import { findConstructorImplementation, isClassDefinition } from "../shared/class-syntax.js";
import { hasDefaultModifier, hasExportModifier } from "../shared/declaration-modifiers.js";
import { functionInstanceName } from "../shared/named-evaluation.js";
import { emitThrowTypeErrorIf } from "./throw-type-error.js";

const DYNAMIC: IrType = Object.freeze({ kind: "dynamic" });

/**
 * (#7354 L0c) A function declaration with a body inside a function, not a script's: on the Prepared lane it is a
 * function value its function makes at entry (from-ast hoists one with the all-dynamic contract), so the program may
 * create function objects.
 */
export function isFunctionLocalDeclaration(node: ts.Node): node is ts.FunctionDeclaration {
  return ts.isFunctionDeclaration(node) && node.body !== undefined && !ts.isSourceFile(node.parent);
}

/** The body of the function `node` is declared in, if any. */
export function enclosingFunctionBody(node: ts.Node): ts.Node | undefined {
  return (ts.findAncestor(node.parent, ts.isFunctionLike) as ts.FunctionLikeDeclaration | undefined)?.body;
}

/** (#7829) A program's carrier-export projection (`exportCarrierProjection`), of the exports of its entry. */
export interface CarrierExportProgram {
  readonly entrySource?: ts.SourceFile;
  readonly exportCarrierProjection?: "standalone-native";
}

/** (#7829, #7842) Whether the program's exports are carrier globals: the standalone-native projection. */
export function exportsCarriers(program: Pick<CarrierExportProgram, "exportCarrierProjection"> | undefined): boolean {
  return program?.exportCarrierProjection === "standalone-native";
}

/**
 * (#7829, #7833) Whether the program's export of a declaration is its value: under the carrier-export projection, an
 * entry declaration that is (#7842) a class, or a synchronous function without a primitive signature
 * (`primitiveSignature`), which no function export presents. Its export is its home, a global of the dynamic carrier.
 * A function with one keeps its direct function export. An async one keeps the presentation's Promise branch: a home
 * carries no async function's value (its trampoline would box an AsyncGenerator or a Promise of a dynamic
 * fulfillment).
 */
export function exportsAsValue(
  checker: ts.TypeChecker,
  declaration: ValueDeclaration,
  program: CarrierExportProgram | undefined,
): boolean {
  return (
    exportsCarriers(program) &&
    declaration.getSourceFile() === program?.entrySource &&
    (ts.isClassDeclaration(declaration) ||
      ((ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Async) === 0 &&
        primitiveSignature(checker, declaration) === undefined))
  );
}

/**
 * (#7840) A top-level declaration whose binding holds its value in a home: a function declaration read as a value, or
 * a class declaration.
 */
export type ValueDeclaration = ts.FunctionDeclaration | ts.ClassDeclaration;

/**
 * (#7840) A class declaration with code that has a binding: its binding holds its constructor's function object.
 * (#7842) An anonymous `export default class` has the module's `*default*` binding.
 */
export function isClassValueDeclaration(node: ts.Node): node is ts.ClassDeclaration {
  return (
    isClassDefinition(node) && ts.isClassDeclaration(node) && (node.name !== undefined || hasDefaultModifier(node))
  );
}

/**
 * (#7842) The declarations `file` exports by name: a function with a body or a class with a binding that an `export`
 * modifier marks, and the local target of each `export { … }` specifier, as the checker resolves it (so a nested
 * declaration of the same name is none).
 */
export function exportedDeclarations(file: ts.SourceFile, checker: ts.TypeChecker): ReadonlySet<ts.Declaration> {
  const exported = new Set<ts.Declaration>();
  for (const statement of file.statements) {
    if (
      ((ts.isFunctionDeclaration(statement) && statement.body) || isClassValueDeclaration(statement)) &&
      hasExportModifier(statement)
    )
      exported.add(statement);
    else if (
      ts.isExportDeclaration(statement) &&
      !statement.moduleSpecifier &&
      statement.exportClause &&
      ts.isNamedExports(statement.exportClause)
    )
      for (const element of statement.exportClause.elements) {
        const declaration = checker.getExportSpecifierLocalTargetSymbol(element)?.valueDeclaration;
        if (declaration) exported.add(declaration);
      }
  }
  return exported;
}

/**
 * (#7833) A declaration's binding: its name, or for an anonymous `export default function` the module's
 * `*default*` binding (§16.2.1.6.4), which no source name can spell.
 */
export function valueBindingName(declaration: ValueDeclaration): string {
  return declaration.name?.text ?? "*default*";
}

/** A declaration's function name, which a refusal shows: an anonymous `export default function`'s is `default`. */
export function functionName(declaration: ts.FunctionDeclaration): string {
  return declaration.name?.text ?? "default";
}

/**
 * Top-level function declarations read as values at startup. In a Module graph, a declaration in a leaf is
 * initialized before an importer can observe it. A sole Script also includes Annex B block-function writes. A function's
 * call is no value read: it stays the declaration's direct call; (#7844) a class's call is one, since a class has no
 * direct call. (#7354 C2) `new`'s constructor is one: [[Construct]] takes the function object,
 * its `prototype` included. (#7829) So is an exported declaration, which a local `export { … }` list names or (#7833)
 * an `export` modifier marks (`export default function` included), whose export is its value (`exportedAsValue`:
 * `exportsAsValue`). Its export has no other presentation, so a home its contract cannot have refuses by name
 * (`declarationValues`), not by its export's join.
 */
export function declarationsReadAsValues(
  checker: ts.TypeChecker,
  startupSources: readonly ts.SourceFile[],
  resolvedDependencies: ReadonlyMap<ts.SourceFile, readonly ts.SourceFile[]> | undefined,
  supportsModuleHome: (declaration: ts.FunctionDeclaration) => boolean,
  exportedAsValue: (declaration: ValueDeclaration) => boolean,
): readonly ValueDeclaration[] {
  const multiple = startupSources.length > 1;
  const modules = startupSources.every(ts.isExternalModule);
  if (multiple && !modules) return [];
  const owners = multiple
    ? startupSources.filter((source) => isLeafModule(source, resolvedDependencies))
    : startupSources;
  if (owners.length === 0) return [];
  const read = new Set<ts.Declaration>();
  const called = new Set<ts.Declaration>();
  const exported = new Set(startupSources.flatMap((source) => [...exportedDeclarations(source, checker)]));
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && (readsValue(node) || isCallee(node))) {
      if (!modules || (isValueReference(node) && !ts.isImportSpecifier(node.parent))) {
        let symbol = modules ? identifierValueSymbol(checker, node) : checker.getSymbolAtLocation(node);
        if (modules && symbol && (symbol.flags & ts.SymbolFlags.Alias) !== 0) symbol = checker.getAliasedSymbol(symbol);
        if (symbol?.valueDeclaration) (isCallee(node) ? called : read).add(symbol.valueDeclaration);
      }
    }
    ts.forEachChild(node, visit);
  };
  for (const source of startupSources) visit(source);
  // (#7372 2a-3) An Annex B block function of its name writes the binding: calls of the name then read the home.
  // (#7840) A read class is too: nothing calls a class's constructor but through its value. (#7844) So is a called
  // one: a class has no direct call, and its value's [[Call]] throws. (#7842) So is an exported one.
  const exportedValue = (declaration: ValueDeclaration) => exported.has(declaration) && exportedAsValue(declaration);
  return owners.flatMap((source) =>
    source.statements.filter(
      (statement): statement is ValueDeclaration =>
        (isClassValueDeclaration(statement) &&
          (read.has(statement) || called.has(statement) || exportedValue(statement))) ||
        (ts.isFunctionDeclaration(statement) &&
          (!multiple || supportsModuleHome(statement)) &&
          ((statement.name !== undefined &&
            (read.has(statement) || annexBWritesScriptBinding(source, statement.name.text))) ||
            exportedValue(statement))),
    ),
  );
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

const isCallee = (identifier: ts.Identifier): boolean =>
  ts.isCallExpression(identifier.parent) && identifier.parent.expression === identifier;

/**
 * The startup bindings of the homes, numbered after the script's declarations (`firstOrdinal`). A function
 * declaration's is `var`-like: mutable and set at instantiation (the module-init stores the value before any other
 * code). (#7840, #7842) A class's is `let`-like (§15.7.15): mutable, initialized where its statement runs
 * (InitializeBoundName), with no TDZ slot since select admits no read that may precede that
 * (`prepared-class-refusals.ts`).
 */
export function declarationValueBindings(
  sourceFile: ts.SourceFile,
  sourceId: IrSourceId,
  declarations: readonly ValueDeclaration[],
  firstOrdinal: number,
): IrModuleInitBindingIntent[] {
  return declarations.map((declaration, index) => {
    const ordinal = firstOrdinal + index;
    const lexical = ts.isClassDeclaration(declaration);
    return Object.freeze({
      declarationOrdinal: ordinal,
      names: Object.freeze([valueBindingName(declaration)]),
      declarationKind: lexical ? ("let" as const) : ("var" as const),
      mutable: true,
      initialization: lexical ? ("tdz" as const) : ("undefined-at-instantiation" as const),
      globalBindingId: irModuleGlobalBindingId(sourceId, ordinal),
      tdzBindingId: null,
      start: declaration.getStart(sourceFile),
      end: declaration.end,
    });
  });
}

/**
 * (#7840) What a function object calls, the one shape every source callable's value takes: the source it is made of
 * (a function declaration, a class method, or a class, the function object of its constructor), the unit its
 * trampoline calls with its own arguments, that unit's contract, and the trampoline's name. A class whose constructor
 * has no code calls no unit: its [[Construct]] answers the new object (§10.2.2 step 10), so the trampoline answers
 * `undefined`. (#7844) A unit whose contract leads with `new.target` (`leadingNewTarget`) gets the trampoline's take.
 */
export interface SourceCallableUnit {
  readonly declaration: ts.FunctionDeclaration | ts.MethodDeclaration | ts.ClassLikeDeclaration;
  readonly unit: { readonly id: IrUnitId; readonly name: string } | undefined;
  readonly contract: UnitContract;
  readonly label: string;
}

/** The part of a unit's direct-call signature a function object's trampoline calls it with. */
type UnitContract = Pick<IrDirectCallSignature, "params" | "returnType" | "leadingNewTarget">;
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
      readonly declaration: ts.ClassDeclaration;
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
 * The callable's unit: a declaration's or a method's own, a class's its constructor's. A function declaration's
 * contract the trampoline cannot carry (a typed parameter) refuses by name; a class member's is all-dynamic.
 */
export function sourceCallableUnit(
  identity: Pick<IrPlanningIdentityContext, "unitIdByDeclaration" | "terminalByUnitId">,
  signatures: UnitContracts,
  declaration: SourceCallableUnit["declaration"],
): SourceCallableUnit {
  const code = ts.isClassLike(declaration) ? findConstructorImplementation(declaration) : declaration;
  const unitId = code && identity.unitIdByDeclaration.get(code);
  const unit = unitId && { id: unitId, name: identity.terminalByUnitId.get(unitId)!.displayName };
  const contract = unit ? signatures.get(unit.id)! : NO_UNIT;
  if (ts.isFunctionDeclaration(declaration) && contract.params.some((type) => type.kind !== "dynamic"))
    refuse(declaration, "has a typed parameter");
  const label = ts.isFunctionDeclaration(declaration)
    ? valueBindingName(declaration)
    : (unit?.name ?? `${declaration.name?.getText() ?? "class"}_new`);
  return { declaration, unit, contract, label };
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
 * A function name with a second declaration (whose last-wins and Annex B semantics are not modelled), or a unit whose
 * contract the trampoline cannot carry, refuses by name, owned by the declaration's unit (`diagnostic`). (#7840) A
 * class binding holds its function object from its statement on, until (#7842) an identifier writes it.
 */
export function declarationValues(
  checker: ts.TypeChecker,
  declarations: readonly ValueDeclaration[],
  startup: readonly IrModuleInitPlan[],
  identity: Pick<IrPlanningIdentityContext, "unitIdByDeclaration" | "terminalByUnitId" | "sourceIdBySourceFile">,
  signatures: UnitContracts,
  diagnostic: IrPlanningDiagnosticOwner,
): readonly DeclarationValue[] {
  return declarations.map((declaration) => {
    const name = valueBindingName(declaration);
    const sourceId = identity.sourceIdBySourceFile.get(declaration.getSourceFile());
    const plan = startup.find((row) => row.sourceId === sourceId)!;
    const binding = plan.bindings.find((row) => row.names[0] === name && row.start === declaration.getStart())!;
    // Where an identifier writes the binding, the home is mutable and untagged.
    const rewritten = declaration.name !== undefined && preparedBindingRewritten(checker, declaration.name);
    const home = (moduleInit: IrUnitId) =>
      moduleInitDynamicHome(moduleInit, plan.sourceId, binding.globalBindingId!, name, {
        type: irDynamic(rewritten ? undefined : JS_TAG_IDS.Function),
        mutable: rewritten,
      });
    if (ts.isClassDeclaration(declaration)) {
      const global = home(plan.unitId!);
      return { declaration, home: global.binding, global };
    }
    diagnostic.active = identity.unitIdByDeclaration.get(declaration)!;
    // A JS symbol also lists the member stores of its function (`f.x = 1`), which declare no binding.
    // (#7372 2a-3) An Annex B block function the checker binds to the file is no second declaration: it has its own
    // block binding and writes this home (`annexb-block-function-values.ts`). (#7833) An anonymous `export default
    // function` is its binding's only declaration, and no identifier writes the binding.
    const own = declaration.name;
    const declarations = own
      ? checker.getSymbolAtLocation(own)!.declarations!.filter(ts.isFunctionDeclaration)
      : [declaration];
    if (declarations.filter((other) => annexBDeclaringRange(other) === null).length > 1)
      refuse(declaration, "has a second declaration");
    const unit = sourceCallableUnit(identity, signatures, declaration);
    // A script without top-level code has no module-init to make the value: nothing of it runs.
    const moduleInit =
      plan.unitId ??
      refuse(
        declaration,
        `is in a ${ts.isExternalModule(declaration.getSourceFile()) ? "module" : "script"} that runs no top-level code`,
      );
    const global = home(moduleInit);
    return { ...unit, declaration, home: global.binding, global };
  });
}

/**
 * A home in the dynamic carrier: a module-init global named `adapterName` (the key its storage is found by), owned
 * and stored by the module-init. (#7372 2a) An Annex B block function's homes are built the same way.
 */
export function moduleInitDynamicHome(
  moduleInit: IrUnitId,
  sourceId: IrSourceId,
  bindingId: IrBindingId,
  adapterName: string,
  { type, mutable }: { readonly type: IrType; readonly mutable: boolean },
): FunctionValueGlobal {
  const binding: ModuleBindingGlobal = {
    ownerUnitId: moduleInit,
    globalRef: irSourceGlobalRef(bindingId, adapterName),
    tdzGlobalRef: null,
    globalName: adapterName,
    tdzGlobalName: null,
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
  readonly resolver?: Parameters<typeof emitFunctionObjectInit>[3];
}

/** The module-init prologue: each declaration's closure, stored in its home. */
export function emitFunctionDeclarationValues(
  cx: FunctionValueHost,
  values: readonly FunctionDeclarationValue[],
): void {
  for (const value of values) cx.builder.emitGlobalSet(value.home.globalRef, emitSourceCallableObject(cx, value));
}

/**
 * A fresh function object of the callable, as a dynamic value: a closure of its trampoline, made a function object
 * (`emitFunctionObjectInit`, named `name` when given). (#7487) A literal `Function` site makes one per evaluation;
 * (#7840) a class definition one for its constructor and one per method.
 */
export function emitSourceCallableObject(cx: FunctionValueHost, unit: SourceCallableUnit, name?: string): IrValueId {
  const signature: IrClosureSignature = { params: unit.contract.params, returnType: DYNAMIC };
  const closure = cx.builder.emitClosureNew(liftTrampoline(cx, unit, signature), signature, [], []);
  emitFunctionObjectInit(cx.builder, closure, unit.declaration, cx.resolver, name);
  const callable = cx.builder.emitCallablePack(closure, signature);
  return cx.builder.emitCall(irRuntimeFuncRef(IR_DYN_CALL_BOX_FN), [callable], irDynamic())!;
}

/**
 * `(__self, ...args) => carrier(unit(...args))`: a derived function of the lowering unit. (#7844) A class's trampoline,
 * and an observer declaration's, first takes [[Construct]]'s record (`takeNewTarget`): a class throws without one
 * (`throwUnlessConstructed`), and a unit that leads with `new.target` receives it.
 */
function liftTrampoline(cx: FunctionValueHost, value: SourceCallableUnit, signature: IrClosureSignature) {
  const { declaration, contract } = value;
  const parameters = contract.params.map((type, index) => [`a${index}`, type] as const);
  const fill = (builder: IrFunctionBuilder, args: readonly IrValueId[], self?: IrValueId) => {
    const newTarget =
      ts.isClassLike(declaration) || contract.leadingNewTarget ? takeNewTarget(builder, self!) : undefined;
    if (ts.isClassLike(declaration)) throwUnlessConstructed(builder, newTarget!, declaration);
    if (!value.unit) return [builder.emitDynUndefined()];
    const target = irUnitFuncRef({ unitId: value.unit.id, name: value.unit.name });
    const unitArgs = contract.leadingNewTarget ? [newTarget!, ...args] : args;
    return [intoCarrier(builder, builder.emitCall(target, unitArgs, contract.returnType), contract.returnType)];
  };
  return liftFunction(cx, `${value.label}__value`, parameters, [DYNAMIC], fill, signature);
}

/**
 * (#7844) A class constructor's [[Call]] throws a TypeError (§10.2.1 step 2): its trampoline's take of [[Construct]]'s
 * record (`newTarget`) is `undefined`, before any argument is used. The message names the class as its `name` property
 * does (NamedEvaluation included).
 */
function throwUnlessConstructed(builder: IrFunctionBuilder, newTarget: IrValueId, node: ts.ClassLikeDeclaration): void {
  const message = `Class constructor ${functionInstanceName(node) ?? ""} cannot be invoked without 'new'`;
  emitThrowTypeErrorIf(
    builder,
    builder.emitTagTest(newTarget, JS_TAG_IDS.Undefined),
    message,
    "js.object.create-type-error",
  );
}

/**
 * The result into the carrier: a void result is `undefined`; any other is boxed, a Boolean under its tag, and the
 * box arm admits it as the kind `carrierKindOf` gives its type, or refuses it by name.
 */
function intoCarrier(builder: IrFunctionBuilder, result: IrValueId | null, type: IrType | null): IrValueId {
  if (result === null || type === null) return builder.emitDynUndefined();
  if (type.kind === "dynamic") return result;
  return builder.emitBox(result, irDynamic(irTypeIsBoolean(type) ? JS_TAG_IDS.Boolean : undefined));
}
