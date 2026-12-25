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
import { isDeclaredNumber, provenNumbers, takesProvenType } from "./number-parameters.js";

/** What the declarations of `sources`, all files of the program with this `entry`, are proven to hold. */
export function provenTypes(
  checker: ts.TypeChecker,
  sources: readonly ts.SourceFile[],
  entry: ts.SourceFile,
): readonly ProvenDeclaration[] {
  const calls = callsInSight(checker, sources, entry);
  if (calls.size === 0) return [];
  const numbers: ReadonlySet<ProvenDeclaration["declaration"]> = new Set(provenNumbers(checker, sources, calls));
  const proven: ProvenDeclaration[] = [...numbers].map((declaration) => ({ declaration, type: "number" }));
  // The flow takes its file for the whole program: another module could change the objects and built-ins it reads.
  // Where no module does more than pass values, the entry, whose results the host gets.
  const [source = entry, ...others] = sources.filter((each) => !onlyPassesValues(each, checker));
  if (others.length > 0) return proven;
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
  ts.SyntaxKind.BooleanKeyword,
  ts.SyntaxKind.VoidKeyword,
  ts.SyntaxKind.Block,
  ts.SyntaxKind.ReturnStatement,
  ts.SyntaxKind.ExpressionStatement,
  ts.SyntaxKind.CallExpression,
  ts.SyntaxKind.PrefixUnaryExpression,
  ts.SyntaxKind.NumericLiteral,
  ts.SyntaxKind.EndOfFileToken,
]);

/**
 * A module of functions that only call what it imports, and `Number`, with what they get, as the typed entry of a
 * benchmark does, and the entries for the host (`checker/host-functions.ts`). It can change neither an object nor a
 * built-in: `++` and `--` reach only its own parameters.
 */
function onlyPassesValues(source: ts.SourceFile, checker: ts.TypeChecker): boolean {
  const isKnown = (name: ts.Identifier): boolean =>
    name.text === "Number" ||
    identifierValueSymbol(checker, name)?.declarations?.some((each) => each.getSourceFile() === source) === true;
  const doesMore = (node: ts.Node): boolean => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return false;
    if (ts.isIdentifier(node)) return !isKnown(node);
    return !PASSES_VALUES.has(node.kind) || forEachChild(node, doesMore) === true;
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
