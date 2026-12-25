// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9065) The parameters and results without an annotation that only ever hold a number, or only a string.
 *
 * Two proofs answer. `number-parameters.ts` knows where a missing element may pass for NaN, and follows calls from module
 * to module. The object flow (`object-flow/known-types.ts`) follows values through properties, closures and results of
 * one file. Each answer is declared as if the source said it (`checker/declared-types.ts`), so the lowering has no
 * special case. Only functions all of whose calls are in sight count: another caller would hand over a dynamic value.
 */
import type { ProvenDeclaration, ProvenType } from "../../shared/proven-types.js";
import { forEachChild, ts } from "../../ts-api.js";
import { identifierValueSymbol } from "../../shared/binding-writes.js";
import { isNumber, type Known } from "../analysis/object-flow/known.js";
import { type KnownTypes, knownTypes } from "../analysis/object-flow/known-types.js";
import { parameterIsWritten } from "../numeric/lattice-param-facts.js";
import { type CallsInSight, callsInSight, type NamedFunction, passedArguments } from "./calls-in-sight.js";
import { isDeclaredNumber, numberParameters, takesProvenType } from "./number-parameters.js";

/** What the declarations of `sources`, all files of the program with this `entry`, are proven to hold. */
export function provenTypes(
  checker: ts.TypeChecker,
  sources: readonly ts.SourceFile[],
  entry: ts.SourceFile,
): readonly ProvenDeclaration[] {
  const calls = callsInSight(checker, sources, entry);
  if (calls.size === 0) return [];
  const parameters = numberParameters(checker, sources, calls);
  const proven: ProvenDeclaration[] = parameters.map((declaration) => ({ declaration, type: "number" }));
  const numbers: ReadonlySet<ts.Node> = new Set(parameters);
  // The flow takes its file for the whole program: another module could change the objects and built-ins it reads.
  const [source, ...others] = sources.filter((each) => !onlyPassesValues(each, checker));
  if (!source || others.length > 0) return proven;
  const types = knownTypes(source, checker, (node) =>
    ts.isParameter(node) && (numbers.has(node) || isDeclaredNumber(node)) ? "number" : undefined,
  );
  for (const fn of calls.keys() as Iterable<NamedFunction>)
    if (fn.getSourceFile() === source)
      proven.push(...typesInFunction(fn, types, calls).filter(({ declaration }) => !numbers.has(declaration)));
  return proven;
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
  ts.SyntaxKind.ExportSpecifier,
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
    if (ts.isIdentifier(node)) return !isKnown(node);
    return !(PASSES_VALUES.has(node.kind) || isConversion(node)) || forEachChild(node, doesMore) === true;
  };
  return forEachChild(source, doesMore) !== true;
}

function typesInFunction(fn: NamedFunction, types: KnownTypes, calls: CallsInSight): readonly ProvenDeclaration[] {
  const parameters = fn.parameters.filter(
    (parameter) =>
      takesProvenType(parameter) &&
      // A value stored into it later would need a conversion of its own.
      !parameterIsWritten(parameter) &&
      passedArguments(parameter, calls) !== undefined,
  );
  return [...parameters, ...(fn.type ? [] : [fn])].flatMap((declaration) => {
    const type = provenType(types.declared(declaration));
    return type ? [{ declaration, type }] : [];
  });
}

function provenType({ types, open }: Known): ProvenType | undefined {
  if (open || types.size === 0) return undefined;
  const held = [...types];
  if (held.every(isNumber)) return "number";
  return held.every((type) => type === "string") ? "string" : undefined;
}
