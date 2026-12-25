// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9019) What the option `trustTypes` lets the compiler rely on: the `string` and `boolean` annotations of functions
 * whose calls are all in sight, where every value the source passes or answers shows that type. Every other annotation
 * stays a hint (#9018). Strings that stay in one file are proven without the option (#9065).
 *
 * The proof is the one of `number-parameters.ts` for two more types: it stands on the syntax and on which binding a name
 * reads, never on the checker's types, and asks for what may be another value. It takes a value only in a form that the
 * IR gives the type too, so a kept annotation needs no conversion of the values that reach it.
 */
import type { TypeOracle } from "../../checker/oracle.js";
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { everyYieldedValue } from "../analysis/carrier-expression.js";
import { leastFixpointOfQuestions } from "../analysis/least-fixpoint.js";
import { isComparisonResultOperator } from "../analysis/operand-admissibility.js";
import { preparedOtherWrites } from "../modules/module-binding-script-var.js";
import { type CallsInSight, type NamedFunction, callsInSight, passedArguments } from "./calls-in-sight.js";
import { returnedExpressions } from "./function-body-shape.js";

type TrustedKind = ts.SyntaxKind.StringKeyword | ts.SyntaxKind.BooleanKeyword;
const LITERALS: Readonly<Record<TrustedKind, ReadonlySet<ts.SyntaxKind>>> = {
  [ts.SyntaxKind.StringKeyword]: new Set([ts.SyntaxKind.StringLiteral, ts.SyntaxKind.NoSubstitutionTemplateLiteral]),
  [ts.SyntaxKind.BooleanKeyword]: new Set([ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword]),
};

/** The annotations of `sources`, all files of the program with this `entry`, that are surely right. */
export function trustedAnnotations(
  checker: ts.TypeChecker,
  sources: readonly ts.SourceFile[],
  oracle: TypeOracle,
  entry: ts.SourceFile,
): ReadonlySet<ts.Node> {
  const calls = callsInSight(checker, sources, entry);
  const trusted = [ts.SyntaxKind.StringKeyword, ts.SyntaxKind.BooleanKeyword] as const;
  return new Set(trusted.flatMap((kind) => annotationsOf(kind, checker, calls, oracle)));
}

function annotationsOf(
  kind: TrustedKind,
  checker: ts.TypeChecker,
  calls: CallsInSight,
  oracle: TypeOracle,
): readonly ts.TypeNode[] {
  const solved = leastFixpointOfQuestions();
  const mayBeOther = solved((node: ts.Expression): boolean => !showsKind(node));
  const isOfKind = (value: ts.Expression): boolean =>
    everyYieldedValue(value, (yielded) => !mayBeOther(skipOuterExpressions(yielded)));

  const showsKind = (node: ts.Expression): boolean => {
    if (LITERALS[kind].has(node.kind)) return true;
    if (ts.isIdentifier(node)) return nameIsOfKind(oracle.aliasedValueDeclarationOf(node));
    if (ts.isCallExpression(node)) return callIsOfKind(node);
    return kind === ts.SyntaxKind.StringKeyword ? joinsStrings(node) : decides(node);
  };
  /** Not a template: it is a dynamic value in a module that joins dynamic strings. */
  const joinsStrings = (node: ts.Expression): boolean =>
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.PlusToken &&
    isOfKind(node.left) &&
    isOfKind(node.right);
  const decides = (node: ts.Expression): boolean =>
    ts.isPrefixUnaryExpression(node)
      ? node.operator === ts.SyntaxKind.ExclamationToken
      : ts.isBinaryExpression(node) && isComparisonResultOperator(node.operatorToken.kind);
  /** A variable may have a home of its own for any value, whatever it holds. */
  const nameIsOfKind = (declaration: ts.Declaration | undefined): boolean =>
    declaration !== undefined && ts.isParameter(declaration) && !parameterMayBeOther(declaration);
  const callIsOfKind = ({ expression }: ts.CallExpression): boolean => {
    const callee = ts.isIdentifier(expression) ? oracle.aliasedValueDeclarationOf(expression) : undefined;
    return callee !== undefined && calls.has(callee) && !resultMayBeOther(callee as NamedFunction);
  };
  const resultMayBeOther = solved(
    (fn: NamedFunction): boolean => fn.type?.kind !== kind || returnedExpressions(fn)?.every(isOfKind) !== true,
  );
  const parameterMayBeOther = solved((parameter: ts.ParameterDeclaration): boolean => {
    const { parent: fn, name, type, questionToken } = parameter;
    // The IR gives a parameter that is stored no slot of its type. A `this` parameter takes no argument.
    if (type?.kind !== kind || questionToken || !ts.isIdentifier(name) || declaresThis(fn)) return true;
    return (
      preparedOtherWrites(checker, name)?.length !== 0 || passedArguments(parameter, calls)?.every(isOfKind) !== true
    );
  });
  return ([...calls.keys()] as NamedFunction[]).flatMap((fn) => [
    ...fn.parameters.filter((parameter) => !parameterMayBeOther(parameter)).map(({ type }) => type!),
    ...(resultMayBeOther(fn) ? [] : [fn.type!]),
  ]);
}

const declaresThis = ({ parameters }: ts.SignatureDeclaration): boolean => parameters[0]?.name.getText() === "this";
