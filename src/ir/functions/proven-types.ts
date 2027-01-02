// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9065) The parameters and results without an annotation that only ever hold a number, or only a string, or (#9091,
 * `typed-array-flow.ts`) typed arrays of one type, or (#9302) arrays of numbers.
 *
 * Two proofs answer for the primitives. `number-parameters.ts` knows where a missing element may pass for NaN, and
 * follows calls from module to module. The object flow (`object-flow/known-types.ts`) follows values through properties,
 * closures and results of one file, or (#10942) of all files where they are analyzed as one program. Each answer is
 * declared as if the source said it (`checker/declared-types.ts`), so the lowering has no special case. Only functions all
 * of whose calls are in sight count: another caller would hand over a dynamic value. (#9173) So do closures
 * (`known-closures.ts`), whose form `shared/known-closures.ts` keeps for the lowering of their calls.
 */
import type { ProvenDeclaration, ProvenType } from "../../shared/proven-types.js";
import { forEachChild, ts } from "../../ts-api.js";
import { hasDynamicScope, identifierValueSymbol } from "../../shared/binding-writes.js";
import { isLetOrConstDeclarationList } from "../../shared/var-declaration-lists.js";
import { isArray, isNumber, type Known, onlyHolds } from "../analysis/object-flow/known.js";
import { INDEX } from "../analysis/object-flow/objects.js";
import { type KnownTypes, knownTypesInTime } from "../analysis/object-flow/known-types.js";
import { initializedVariables, preparedOtherWrites } from "../modules/module-binding-script-var.js";
import { parameterIsWritten } from "../numeric/lattice-param-facts.js";
import { leavesBuiltIns, runsWithLibrary } from "../realm-library/program-parts.js";
import { pristineBuiltinGlobal } from "../realm/builtin-global-binding.js";
import { enclosingFunction } from "./function-declaration-values.js";
import {
  type CallsInSight,
  callsInSight,
  declarationRead,
  type NamedFunction,
  passedArguments,
} from "./calls-in-sight.js";
import { recordKnownClosure } from "../../shared/known-closures.js";
import { type KnownClosureGroup, knownClosures } from "./known-closures.js";
import { mixedTailCalls } from "./tail-call-cycles.js";
import { isDeclaredNumber, provenNumbers, takesProvenType } from "./number-parameters.js";
import { type TypedArrayFlow, type TypedArrayGroup, typedArrayFlow } from "./typed-array-flow.js";

/**
 * Every read of the variable finds the value of its initializer or throws. Asked before the program has its types, so
 * that a function's own `var` counts as one that may be read too early.
 */
export function initializerKeepers(
  checker: ts.TypeChecker,
  sources: readonly ts.SourceFile[],
): (variable: ts.VariableDeclaration) => boolean {
  const isInitializedAtTop = initializedVariables(checker, sources);
  return (variable) =>
    ts.isIdentifier(variable.name) &&
    (enclosingFunction(variable)
      ? isLetOrConstDeclarationList(variable.parent as ts.VariableDeclarationList)
      : isInitializedAtTop(variable)) &&
    preparedOtherWrites(checker, variable.name)?.length === 0;
}

/** The typed arrays that only variables and functions whose calls are all in sight hold: `typed-array-vectors.ts` picks from them. */
export const typedArraysOfCalls = (
  checker: ts.TypeChecker,
  sources: readonly ts.SourceFile[],
  calls: CallsInSight,
): TypedArrayFlow =>
  typedArrayFlow({
    sources,
    calls: () => calls,
    declarationOf: (name) => declarationRead(checker, name),
    isBuiltinConstructor: pristineBuiltinGlobal(checker, sources),
    keepsInitializer: initializerKeepers(checker, sources),
  });

/** What `calls`, all in sight, prove of numbers and typed arrays: none of it depends on what an object's key finds. */
function provenByCalls(checker: ts.TypeChecker, sources: readonly ts.SourceFile[], calls: CallsInSight) {
  const typedArrays = typedArraysOfCalls(checker, sources, calls);
  const numbers = provenNumbers(checker, sources, calls, typedArrays);
  const proven: ProvenDeclaration[] = [
    ...numbers.map((declaration): ProvenDeclaration => ({ declaration, type: "number" })),
    ...typedArrays.groups.flatMap((group) => declaredByGroup(group, checker)),
  ];
  return { numbers, proven };
}

export interface ProgramGoal {
  readonly isScript?: boolean;
  /** (#8635) A library or a program on one: the other may replace the built-ins that the object flow reads. */
  readonly sharesRealm?: boolean;
  /** (#9190) A guarded key misses a built-in: only the numbers are proven then, without the object flow. */
  readonly guardsKeys?: boolean;
  /** (#9912) For a Script whose other top-level names are private (`declareOnly`): its global ones. */
  readonly globalNames?: readonly string[];
}

/** What the object flow shows, and the files of which it knows all there is to know. */
export interface ProofFlow {
  readonly types: KnownTypes;
  readonly files: ReadonlySet<ts.SourceFile>;
}

/** Who analyses for the proofs. The flow holds for the files with the proven types declared as well. */
export interface ProofFlows {
  ofFile(...of: Parameters<typeof knownTypesInTime>): KnownTypes | undefined;
  /** (#10942) The flow of a program of several files, where there is one. */
  ofProgram(checker: ts.TypeChecker, sources: readonly ts.SourceFile[], entry: ts.SourceFile): ProofFlow | undefined;
}

const FILE_ALONE: ProofFlows = { ofFile: knownTypesInTime, ofProgram: () => undefined };

/** What the declarations of `sources`, all files of the program with this `entry`, are proven to hold. */
export function provenTypes(
  checker: ts.TypeChecker,
  sources: readonly ts.SourceFile[],
  entry: ts.SourceFile,
  { isScript, sharesRealm, guardsKeys }: ProgramGoal = {},
  flows: ProofFlows = FILE_ALONE,
): readonly ProvenDeclaration[] {
  const calls = callsInSight(checker, sources, entry);
  if (sources.some(hasDynamicScope)) return [];
  const { numbers, proven } = provenByCalls(checker, sources, calls);
  const heldNumbers: ReadonlySet<ts.Node> = new Set(numbers);
  const declared: ReadonlySet<ts.Node> = new Set(proven.map(({ declaration }) => declaration));
  if (sharesRealm || guardsKeys) return proven;
  const numberOf = (node: ts.Node) =>
    ts.isParameter(node) && (heldNumbers.has(node) || isDeclaredNumber(node)) ? "number" : undefined;
  const overFile = (file: ts.SourceFile): ProofFlow | undefined => {
    const hasLibrary = runsWithLibrary(sources);
    const types = flows.ofFile(file, checker, { proven: numberOf, isScript, hasLibrary });
    return types && { types, files: new Set([file]) };
  };
  // The flow over a file takes it for the whole program: another module could change the objects and built-ins it reads.
  // Where no module does more than pass values, the entry, whose results the host gets.
  const [file = entry, ...others] = sources.filter((each) => !leavesBuiltIns(each) && !onlyPassesValues(each, checker));
  const flow = others.length > 0 ? flows.ofProgram(checker, sources, entry) : overFile(file);
  if (!flow) return proven;
  for (const fn of calls.keys() as Iterable<NamedFunction>)
    if (flow.files.has(fn.getSourceFile()))
      proven.push(...typesInFunction(fn, flow.types, calls).filter(({ declaration }) => !declared.has(declaration)));
  return withTailCalls(flow, proven);
}

/** `proven` and the forms of the known closures, but for the results that strict tail calls keep from a type (#9799). */
function withTailCalls(
  { types, files }: ProofFlow,
  proven: readonly ProvenDeclaration[],
): readonly ProvenDeclaration[] {
  const groups = knownClosures(files, types);
  const mixed = mixedTailCalls(
    [
      ...proven
        .filter(({ declaration }) => !ts.isParameter(declaration) && files.has(declaration.getSourceFile()))
        .map(({ declaration, type }) => ({ functions: new Set([declaration]), type })),
      ...groups.map(({ closures, form }) => ({ functions: closures, type: form.result })),
    ],
    types,
  );
  const isMixed = ({ closures }: KnownClosureGroup): boolean => [...closures].some((closure) => mixed.has(closure));
  return [
    ...proven.filter(({ declaration }) => !mixed.has(declaration)),
    ...groups.flatMap((group) =>
      declaredByCalls(isMixed(group) ? { ...group, form: { ...group.form, result: "any" } } : group),
    ),
  ];
}

/**
 * The whole form is declared, also where it says `any`: else the checker gives a variable of several functions the type
 * of the first one's body.
 */
function declaredByCalls({ closures, calls, form }: KnownClosureGroup): readonly ProvenDeclaration[] {
  closures.forEach((closure) => recordKnownClosure(closure, form));
  calls.forEach(([only, ...others], call) => recordKnownClosure(call, others.length ? form : { ...form, only }));
  return [...closures].flatMap((closure) => [
    { declaration: closure, type: form.result },
    ...closure.parameters.map((declaration, index) => ({ declaration, type: form.parameters[index]! })),
  ]);
}

function declaredByGroup({ type, places }: TypedArrayGroup, checker: ts.TypeChecker): readonly ProvenDeclaration[] {
  const named = (place?: ts.Node) => checker.resolveName(type, place, ts.SymbolFlags.Type, false);
  // The module of a helper may have a class of that name.
  const isOwnType = (place: ts.Node): boolean => named(place) !== named();
  return [...places].flatMap((declaration) =>
    ts.isVariableDeclaration(declaration) || declaration.type || isOwnType(declaration)
      ? []
      : [{ declaration, type: { typedArray: type } }],
  );
}

const PASSES_VALUES: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.FunctionDeclaration,
  ts.SyntaxKind.ExportKeyword,
  ts.SyntaxKind.Parameter,
  ts.SyntaxKind.NumberKeyword,
  ts.SyntaxKind.Block,
  ts.SyntaxKind.ReturnStatement,
  ts.SyntaxKind.ExpressionStatement,
  ts.SyntaxKind.CallExpression,
  ts.SyntaxKind.NumericLiteral,
  ts.SyntaxKind.EndOfFileToken,
  // (#9274) What the entry for the host is written with, too (`checker/host-functions.ts`).
  ts.SyntaxKind.BooleanKeyword,
  ts.SyntaxKind.VoidKeyword,
  ts.SyntaxKind.ExportDeclaration,
  ts.SyntaxKind.NamedExports,
]);

/** Converts its operand, and stores nothing. */
const isConversion = (node: ts.Node): boolean =>
  ts.isPrefixUnaryExpression(node) &&
  (node.operator === ts.SyntaxKind.PlusToken || node.operator === ts.SyntaxKind.ExclamationToken);

/**
 * A module of functions that only call what it imports, and `Number`, with what they get, convert it and answer it, as
 * the typed entry of a benchmark does. It can change neither an object nor a built-in. What it imports it only calls:
 * an imported object that it passes or exports could be changed by who gets it.
 */
function onlyPassesValues(source: ts.SourceFile, checker: ts.TypeChecker): boolean {
  const isKnown = (name: ts.Identifier): boolean => {
    const { parent } = name;
    const isCalled = ts.isCallExpression(parent) && parent.expression === name;
    if (isCalled && name.text === "Number") return true;
    const symbol = ts.isExportSpecifier(parent)
      ? checker.getExportSpecifierLocalTargetSymbol(parent)
      : identifierValueSymbol(checker, name);
    return (
      symbol?.declarations?.some(
        (each) => each.getSourceFile() === source && (isCalled || !(symbol.flags & ts.SymbolFlags.Alias)),
      ) === true
    );
  };
  const doesMore = (node: ts.Node): boolean => {
    if (ts.isImportDeclaration(node)) return false;
    // The name others see it by, which may be a string, is none that the module reads.
    if (ts.isExportSpecifier(node)) return doesMore(node.propertyName ?? node.name);
    if (ts.isIdentifier(node)) return !isKnown(node);
    return !(PASSES_VALUES.has(node.kind) || isConversion(node)) || forEachChild(node, doesMore) === true;
  };
  return forEachChild(source, doesMore) !== true;
}

function typesInFunction(fn: NamedFunction, types: KnownTypes, calls: CallsInSight): readonly ProvenDeclaration[] {
  const parameters = fn.parameters.filter(
    (parameter) =>
      ts.isIdentifier(parameter.name) &&
      // A value stored into it later would need a conversion of its own.
      !parameterIsWritten(parameter) &&
      passedArguments(parameter, calls) !== undefined,
  );
  return [...parameters, fn].flatMap((declaration) => {
    const type = declaration.type ? undefined : provenType(types.declared(declaration), types, declaration);
    // `takesProvenType` is about the members of a primitive: an array has its elements itself.
    const isTaken = type === "number[]" || !ts.isParameter(declaration) || takesProvenType(declaration);
    return type && isTaken ? [{ declaration, type }] : [];
  });
}

function provenType(known: Known, { flow }: KnownTypes, at: ts.Node): ProvenType | undefined {
  if (onlyHolds(known, isArray)) return onlyHolds(flow.stored(known, INDEX, at), isNumber) ? "number[]" : undefined;
  if (onlyHolds(known, isNumber)) return "number";
  return onlyHolds(known, (type) => type === "string") ? "string" : undefined;
}
