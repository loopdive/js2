// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9156) Whether an exported function may answer another type than the one the checker infers. The checker gives a
 * variable the type it starts with: `let y = 1; y = "one"; return y;` is a number to it. So an inferred result is a
 * guess, while a written one is the function's interface.
 *
 * Every question asks what may be of another type, so values that only depend on each other keep theirs. It follows
 * variables, members and calls of the program, and believes the checker about built-ins, elements and written member
 * types: a store under a computed key (`state[key] = value`) is not seen.
 */
import { checkerOracleOf, identifierWriteTag, jsTagsOfFact, type TypeOracle } from "../checker/oracle.js";
import { everyYieldedValue, yieldsOperandOrSum } from "../ir/analysis/carrier-expression.js";
import { leastFixpointOfQuestions } from "../ir/analysis/least-fixpoint.js";
import { someReturnedValue } from "../ir/functions/function-returns.js";
import { preparedOtherWrites } from "../ir/modules/module-binding-script-var.js";
import { isAmbientDeclaration } from "../shared/ambient-declarations.js";
import { type IdentifierWrite, isAssignmentOperator, skipOuterExpressions } from "../shared/binding-writes.js";
import { forEachChild, ts } from "../ts-api.js";
import type { BridgedExport } from "../value-bridge-exports.js";

type Tag = "number" | "boolean";
type Question<Node> = (node: Node) => boolean;

interface Program {
  readonly checker: ts.TypeChecker;
  readonly oracle: TypeOracle;
  /** The assignments to a member of each name. */
  readonly memberStores: ReadonlyMap<string, readonly ts.BinaryExpression[]>;
}

/** Answers whether an export may give JavaScript something else than the number or Boolean of its `scalars`. */
export function otherResults(
  checker: ts.TypeChecker,
  sources: readonly ts.SourceFile[],
): Question<Pick<BridgedExport, "declaration" | "scalars">> {
  const program = { checker, oracle: checkerOracleOf(checker), memberStores: memberStoresOf(sources) };
  const questions = { number: otherResult(program, "number"), boolean: otherResult(program, "boolean") };
  return ({ declaration, scalars }) => {
    const tag = scalars?.result;
    if (!declaration || declaration.type || (tag !== "number" && tag !== "boolean")) return false;
    return questions[tag](declaration as ts.FunctionLikeDeclaration);
  };
}

/** Whether a function may answer something else than a `tag`. */
function otherResult({ checker, oracle, memberStores }: Program, tag: Tag): Question<ts.FunctionLikeDeclaration> {
  const solved = leastFixpointOfQuestions();
  const isTyped = (node: ts.Node): boolean => {
    const tags = jsTagsOfFact(oracle.typeFactOf(node));
    return tags.size === 1 && tags.has(tag);
  };
  const value = (expression: ts.Expression): boolean =>
    !everyYieldedValue(skipOuterExpressions(expression), (yielded) => !leaf(skipOuterExpressions(yielded)));
  const leaf = solved((node: ts.Expression): boolean => {
    if (!isTyped(node)) return true;
    // An operand of another type answers here only where the type of the whole says so.
    if (yieldsOperandOrSum(node)) return [node.left, node.right].some((operand) => isTyped(operand) && value(operand));
    if (ts.isIdentifier(node)) return declared(oracle.aliasedValueDeclarationOf(node));
    if (ts.isPropertyAccessExpression(node)) return declared(oracle.declarationsOf(node.name)[0]);
    if (ts.isCallExpression(node)) return callee(skipOuterExpressions(node.expression));
    return false;
  });
  const declared = solved((declaration: ts.Declaration | undefined): boolean => {
    if (!declaration) return true;
    if (isAmbientDeclaration(declaration) || ts.isEnumMember(declaration)) return false;
    if (ts.isVariableDeclaration(declaration))
      return (declaration.initializer !== undefined && value(declaration.initializer)) || storesOther(declaration);
    const { type } = declaration as ts.ParameterDeclaration | ts.PropertyDeclaration;
    if (ts.isParameter(declaration)) return !type || storesOther(declaration);
    if (type) return false;
    if (ts.isGetAccessor(declaration)) return result(declaration);
    if (!ts.isPropertyAssignment(declaration) && !ts.isPropertyDeclaration(declaration)) return true;
    const { name, initializer } = declaration;
    return !ts.isIdentifier(name) || !initializer || value(initializer) || memberStoresOther(name.text);
  });
  const storesOther = ({ name }: ts.VariableDeclaration | ts.ParameterDeclaration): boolean =>
    !ts.isIdentifier(name) || preparedOtherWrites(checker, name)?.some(isOther) !== false;
  const isOther = (write: IdentifierWrite): boolean =>
    write.kind === "value" ? value(write.expr) : identifierWriteTag(oracle, write, tag, false) !== tag;
  const memberStoresOther = (name: string): boolean => memberStores.get(name)?.some(value) === true;
  const callee = (called: ts.Expression): boolean => {
    const declaration = ts.isPropertyAccessExpression(called)
      ? oracle.declarationsOf(called.name)[0]
      : oracle.aliasedValueDeclarationOf(called);
    if (declaration && isAmbientDeclaration(declaration)) return false;
    const fn = declaration && ts.isVariableDeclaration(declaration) ? declaration.initializer : declaration;
    return !fn || !ts.isFunctionLike(fn) || result(fn as ts.FunctionLikeDeclaration);
  };
  const result = solved(({ body }: ts.FunctionLikeDeclaration): boolean => {
    if (!body) return true;
    return ts.isBlock(body) ? someReturnedValue(body, value) : value(body);
  });
  return result;
}

function memberStoresOf(sources: readonly ts.SourceFile[]): ReadonlyMap<string, readonly ts.BinaryExpression[]> {
  const stores = new Map<string, ts.BinaryExpression[]>();
  const visit = (node: ts.Node): void => {
    if (ts.isBinaryExpression(node) && isAssignmentOperator(node.operatorToken.kind)) {
      const target = skipOuterExpressions(node.left);
      if (ts.isPropertyAccessExpression(target))
        stores.set(target.name.text, [...(stores.get(target.name.text) ?? []), node]);
    }
    forEachChild(node, visit);
  };
  sources.forEach(visit);
  return stores;
}
