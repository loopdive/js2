// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9156) Whether an exported function may answer another type than the one the checker infers. The checker gives a
 * variable the type it starts with: `let y = 1; y = "one"; return y;` is a number to it. So an inferred result is a
 * guess, while a written one is the function's interface.
 *
 * The checker is believed unless the program shows otherwise: a store of another type, or of `any`, into a variable or
 * member the result comes from, or into the function that is called for it, also one that overrides it. Values that only
 * depend on each other keep their type. A store under a computed key and one into an array are not seen.
 */
import { checkerOracleOf, identifierWriteTag, jsTagsOfFact } from "../checker/oracle.js";
import { everyYieldedValue, yieldsOperandOrSum } from "../ir/analysis/carrier-expression.js";
import { leastFixpointOfQuestions } from "../ir/analysis/least-fixpoint.js";
import { effectiveIrReturnTypeNode } from "../ir/functions/effective-type-annotations.js";
import { someReturnedValue } from "../ir/functions/function-returns.js";
import { preparedOtherWrites } from "../ir/modules/module-binding-script-var.js";
import { type IdentifierWrite, outermostParenthesized, skipOuterExpressions } from "../shared/binding-writes.js";
import { ts } from "../ts-api.js";
import type { BridgedExport } from "../value-bridge-exports.js";
import { type MemberStore, memberSites } from "./member-sites.js";

type Tag = "number" | "boolean";
type Question<Node> = (node: Node) => boolean;

/** Answers whether an export may give JavaScript something else than the number or Boolean of its `scalars`. */
export function otherResults(
  checker: ts.TypeChecker,
  sources: readonly ts.SourceFile[],
): Question<Pick<BridgedExport, "declaration" | "scalars">> {
  const sites = memberSites(checkerOracleOf(checker), sources);
  const questions = { number: otherResult(checker, sites, "number"), boolean: otherResult(checker, sites, "boolean") };
  return ({ declaration, scalars }) => {
    const tag = scalars?.result;
    if (!declaration || (tag !== "number" && tag !== "boolean")) return false;
    if (ts.isJSDocSignature(declaration) || effectiveIrReturnTypeNode(declaration)) return false;
    // `export let f = () => 1` may hold another function later.
    const holder = ts.isArrowFunction(declaration) && outermostParenthesized(declaration).parent;
    return questions[tag](holder && ts.isVariableDeclaration(holder) ? holder : declaration);
  };
}

/** Whether a call of the function a declaration makes may answer something else than a `tag`. */
function otherResult(
  checker: ts.TypeChecker,
  sites: ReturnType<typeof memberSites>,
  tag: Tag,
): Question<ts.Declaration> {
  const oracle = checkerOracleOf(checker);
  const solved = leastFixpointOfQuestions();
  const isTyped = (node: ts.Node): boolean => {
    const tags = jsTagsOfFact(oracle.typeFactOf(node));
    return tags.size === 1 && tags.has(tag);
  };

  const value = (expression: ts.Expression): boolean =>
    !everyYieldedValue(expression, (yielded) => isTyped(yielded) && !holdsOther(yielded));
  /** Of an expression the checker gives the `tag`. */
  const holdsOther = solved((node: ts.Expression): boolean => {
    // `x!` only takes `undefined` and `null` away from the type.
    if (ts.isNonNullExpression(node)) return holdsOther(skipOuterExpressions(node));
    if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isTypeAssertionExpression(node))
      return value(node.expression);
    // An operand of another type answers here only where the type of the whole says so.
    if (yieldsOperandOrSum(node)) return [node.left, node.right].some((operand) => isTyped(operand) && value(operand));
    if (ts.isCallExpression(node)) return called(skipOuterExpressions(node.expression));
    const declaration = declarationOf(node);
    return declaration !== undefined && declared(declaration);
  });
  const declarationOf = (node: ts.Expression): ts.Declaration | undefined =>
    ts.isIdentifier(node) ? oracle.aliasedValueDeclarationOf(node) : sites.declarationOf(node);
  const declared = solved((declaration: ts.Declaration): boolean => {
    if (ts.isVariableDeclaration(declaration) || ts.isParameter(declaration))
      return (declaration.initializer !== undefined && value(declaration.initializer)) || storesOther(declaration);
    return sites.definitions(declaration).some(definesOther) || sites.stores(declaration).some(isOtherMember);
  });
  const definesOther = (member: ts.Declaration): boolean => {
    if (ts.isShorthandPropertyAssignment(member)) return value(member.name);
    if (ts.isGetAccessor(member)) return result(member);
    return isInitialized(member) && value(member.initializer);
  };
  const storesOther = ({ name }: ts.VariableDeclaration | ts.ParameterDeclaration): boolean =>
    ts.isIdentifier(name) && preparedOtherWrites(checker, name)?.some(isOther) === true;
  const isOther = (write: IdentifierWrite): boolean =>
    write.kind === "value" ? value(write.expr) : identifierWriteTag(oracle, write, tag, false) !== tag;
  const isOtherMember = (stored: MemberStore): boolean =>
    stored === "number" ? tag !== "number" : stored === "unknown" || value(stored);

  /** A call of `callee` may answer another type: its function does, or another one was stored in its place. */
  const called = (callee: ts.Expression): boolean => {
    if (ts.isFunctionLike(callee)) return result(callee as ts.FunctionLikeDeclaration);
    const declaration = declarationOf(callee);
    return declaration !== undefined && answersOther(declaration);
  };
  const answersOther = solved((declaration: ts.Declaration): boolean => {
    if (ts.isVariableDeclaration(declaration) || ts.isFunctionDeclaration(declaration)) {
      const { name } = declaration;
      if (name && ts.isIdentifier(name) && preparedOtherWrites(checker, name)?.length) return true;
      return makesOther(declaration);
    }
    if (ts.isArrowFunction(declaration) || ts.isFunctionExpression(declaration)) return result(declaration);
    return sites.definitions(declaration).some(makesOther) || sites.stores(declaration).length > 0;
  });
  const makesOther = (declaration: ts.Declaration): boolean => {
    if (ts.isFunctionLike(declaration)) return result(declaration as ts.FunctionLikeDeclaration);
    if (!isInitialized(declaration)) return false;
    return !everyYieldedValue(declaration.initializer, (yielded) => !called(skipOuterExpressions(yielded)));
  };
  const result = solved(({ body }: ts.FunctionLikeDeclaration): boolean => {
    if (!body) return false;
    return ts.isBlock(body) ? someReturnedValue(body, value) : value(body);
  });
  return answersOther;
}

const isInitialized = (node: ts.Declaration): node is ts.Declaration & { readonly initializer: ts.Expression } =>
  (ts.isPropertyAssignment(node) || ts.isPropertyDeclaration(node) || ts.isVariableDeclaration(node)) &&
  node.initializer !== undefined;
