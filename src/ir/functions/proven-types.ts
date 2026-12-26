// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9065) The parameters and results without an annotation that only ever hold a number, or only a string, or (#9091,
 * `typed-array-flow.ts`) typed arrays of one type.
 *
 * Two proofs answer for the primitives. `number-parameters.ts` knows where a missing element may pass for NaN, and
 * follows calls from module to module. The object flow (`object-flow/known-types.ts`) follows values through properties,
 * closures and results of one file. Each answer is declared as if the source said it (`checker/declared-types.ts`), so
 * the lowering has no special case. Only functions all of whose calls are in sight count: another caller would hand over
 * a dynamic value.
 */
import type { ProvenDeclaration, ProvenType } from "../../shared/proven-types.js";
import { forEachChild, ts } from "../../ts-api.js";
import { identifierValueSymbol } from "../../shared/binding-writes.js";
import { isLetOrConstDeclarationList } from "../../shared/var-declaration-lists.js";
import { isNumber, type Known } from "../analysis/object-flow/known.js";
import { type KnownTypes, knownTypes } from "../analysis/object-flow/known-types.js";
import { isInitializedInModule, preparedOtherWrites } from "../modules/module-binding-script-var.js";
import { parameterIsWritten } from "../numeric/lattice-param-facts.js";
import { pristineBuiltinGlobal } from "../realm/builtin-global-binding.js";
import { enclosingFunction } from "./function-declaration-values.js";
import {
  type CallsInSight,
  callsInSight,
  declarationRead,
  type NamedFunction,
  passedArguments,
} from "./calls-in-sight.js";
import { isDeclaredNumber, provenNumbers, takesProvenType } from "./number-parameters.js";
import { type TypedArrayGroup, typedArrayFlow } from "./typed-array-flow.js";

/** What `calls`, all in sight, prove of numbers and typed arrays: none of it depends on what an object's key finds. */
function provenByCalls(checker: ts.TypeChecker, sources: readonly ts.SourceFile[], calls: CallsInSight) {
  const typedArrays = typedArrayFlow({
    sources,
    calls: () => calls,
    declarationOf: (name) => declarationRead(checker, name),
    isBuiltinConstructor: pristineBuiltinGlobal(checker, sources),
    keepsInitializer: (variable) =>
      ts.isIdentifier(variable.name) &&
      (enclosingFunction(variable)
        ? isLetOrConstDeclarationList(variable.parent as ts.VariableDeclarationList)
        : isInitializedInModule(variable, checker)) &&
      preparedOtherWrites(checker, variable.name)?.length === 0,
  });
  const numbers = provenNumbers(checker, sources, calls, typedArrays);
  const proven: ProvenDeclaration[] = [
    ...numbers.map((declaration): ProvenDeclaration => ({ declaration, type: "number" })),
    ...typedArrays.groups.flatMap((group) => declaredByGroup(group, checker)),
  ];
  return { numbers, proven };
}

/** (#9190) {@link provenTypes} without the object flow, which does not know that a guarded key misses a built-in. */
export function provenTypesOfGuardedKeys(
  checker: ts.TypeChecker,
  sources: readonly ts.SourceFile[],
  entry: ts.SourceFile,
): readonly ProvenDeclaration[] {
  const calls = callsInSight(checker, sources, entry);
  return calls.size === 0 ? [] : provenByCalls(checker, sources, calls).proven;
}

/** What the declarations of `sources`, all files of the program with this `entry`, are proven to hold. */
export function provenTypes(
  checker: ts.TypeChecker,
  sources: readonly ts.SourceFile[],
  entry: ts.SourceFile,
  isScript?: boolean,
): readonly ProvenDeclaration[] {
  const calls = callsInSight(checker, sources, entry);
  if (calls.size === 0) return [];
  const { numbers, proven } = provenByCalls(checker, sources, calls);
  const heldNumbers: ReadonlySet<ts.Node> = new Set(numbers);
  const declared: ReadonlySet<ts.Node> = new Set(proven.map(({ declaration }) => declaration));
  // The flow takes its file for the whole program: another module could change the objects and built-ins it reads.
  // Where no module does more than pass values, the entry, whose results the host gets.
  const [source = entry, ...others] = sources.filter((each) => !onlyPassesValues(each, checker));
  if (others.length > 0) return proven;
  const numberOf = (node: ts.Node) =>
    ts.isParameter(node) && (heldNumbers.has(node) || isDeclaredNumber(node)) ? "number" : undefined;
  const types = knownTypes(source, checker, { proven: numberOf, isScript });
  for (const fn of calls.keys() as Iterable<NamedFunction>)
    if (fn.getSourceFile() === source) proven.push(...typesInFunction(fn, types, calls, declared));
  return proven;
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

/**
 * What the flow proves of `fn` beside the types already `declared`. It finds no type for an argument in a function that
 * nobody calls. That call is compiled too, so unless the argument is a literal of the type that all others have, its
 * parameter and the result stay dynamic values.
 */
function typesInFunction(
  fn: NamedFunction,
  types: KnownTypes,
  calls: CallsInSight,
  declared: ReadonlySet<ts.Node>,
): readonly ProvenDeclaration[] {
  const typeOf = (argument: ts.Expression) => provenType(types.expression(argument)) ?? literalType(argument);
  const parameters = fn.parameters.flatMap((declaration) => {
    const type = declared.has(declaration) ? undefined : provenType(types.declared(declaration));
    const passed = passedArguments(declaration, calls);
    return type && passed ? [{ declaration, type, fits: passed.every((argument) => typeOf(argument) === type) }] : [];
  });
  const result =
    fn.type || declared.has(fn) || parameters.some(({ fits }) => !fits) ? undefined : provenType(types.declared(fn));
  return [
    // A value stored into a parameter later would need a conversion of its own.
    ...parameters.filter(
      ({ declaration, fits }) => fits && takesProvenType(declaration) && !parameterIsWritten(declaration),
    ),
    ...(result ? [{ declaration: fn, type: result }] : []),
  ];
}

const literalType = (node: ts.Expression): ProvenType | undefined =>
  ts.isNumericLiteral(node) ? "number" : ts.isStringLiteralLike(node) ? "string" : undefined;

function provenType({ types, open }: Known): ProvenType | undefined {
  if (open || types.size === 0) return undefined;
  const held = [...types];
  if (held.every(isNumber)) return "number";
  return held.every((type) => type === "string") ? "string" : undefined;
}
