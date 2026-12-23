// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What a call, a member read, a construction or a literal answers on the native dynamic lane: the leaves of the two
 * questions of `source-dynamic-provenance.ts` that do not follow a binding or an operator.
 *
 * from-ast answers through the dispatcher, whatever the checker types it: (#8817) a member of the realm's own object
 * (unless it folds, `source-number-answers.ts`), a member of a value that is itself the dynamic value, every method call
 * but one on an annotated receiver, a call through a binding that holds the dynamic value (`var m = Math.floor; m(x)`),
 * `this` whoever binds it (`environmentRead`), and (#8049) every value the realm makes: an array literal, a function, a
 * class, a regular expression, an instance.
 */
import { ts } from "../../ts-api.js";
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { syntacticAnnotation } from "../functions/effective-type-annotations.js";
import { callReadsBinding } from "../modules/module-binding-script-var.js";
import type { RealmGlobals } from "../realm/realm-static-call.js";

/**
 * What a walk asks of a value: `"may-carry"`, whether it may be the dynamic value, fail-closed; `"lowers-dynamic"`,
 * whether from-ast lowers it as the dynamic value, where a value not modelled is not.
 */
export type Question = "may-carry" | "lowers-dynamic";

type MemberAccess = ts.PropertyAccessExpression | ts.ElementAccessExpression;

/**
 * `this`, and (#8049) the values the realm makes. An array literal here is always the realm's: `sourceNumberVectors` has
 * the others.
 */
const DYNAMIC_KINDS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.ThisKeyword,
  ts.SyntaxKind.ObjectLiteralExpression,
  ts.SyntaxKind.ArrayLiteralExpression,
  ts.SyntaxKind.RegularExpressionLiteral,
  ts.SyntaxKind.FunctionExpression,
  ts.SyntaxKind.ArrowFunction,
  ts.SyntaxKind.ClassExpression,
  ts.SyntaxKind.NewExpression,
]);

export interface DynamicAnswerFacts extends Pick<RealmGlobals, "isPristineGlobal"> {
  readonly checker: ts.TypeChecker;
  /** from-ast lowers the value as the dynamic value. */
  readonly lowersDynamic: (expression: ts.Expression) => boolean;
  /** The function's result is the dynamic value by its contract. */
  readonly resultCarries: (callee: ts.FunctionLikeDeclaration) => boolean;
}

export interface DynamicAnswers {
  readonly callCarries: (call: ts.CallExpression, question: Question) => boolean;
  /** from-ast lowers `node`, a leaf of the walk (no binding, call or operator), as the dynamic value. */
  readonly leafLowersDynamic: (node: ts.Expression) => boolean;
}

export function sourceDynamicAnswers(facts: DynamicAnswerFacts): DynamicAnswers {
  const { checker, isPristineGlobal } = facts;
  const isRealmObject = (receiver: ts.Expression): boolean => ts.isIdentifier(receiver) && isPristineGlobal(receiver);
  // A receiver the checker's type describes: a binding with a syntactic annotation.
  const isAnnotated = (receiver: ts.Expression): boolean => {
    const declaration = ts.isIdentifier(receiver) && checker.getSymbolAtLocation(receiver)?.valueDeclaration;
    return (
      !!declaration &&
      (ts.isParameter(declaration) || ts.isVariableDeclaration(declaration)) &&
      syntacticAnnotation(declaration) !== undefined
    );
  };
  const memberLowersDynamic = (member: MemberAccess): boolean => {
    const receiver = skipOuterExpressions(member.expression);
    return isRealmObject(receiver) || facts.lowersDynamic(receiver);
  };
  const callCarries = (call: ts.CallExpression, question: Question): boolean => {
    const direct = sourceFunctionCallee(checker, call);
    if (direct !== undefined) return facts.resultCarries(direct);
    if (question === "may-carry") return true;
    const callee = skipOuterExpressions(call.expression);
    if (isMember(callee)) {
      const receiver = skipOuterExpressions(callee.expression);
      return isRealmObject(receiver) || !isAnnotated(receiver);
    }
    const declaration = checker.getResolvedSignature(call)?.declaration;
    // A function of the realm: called by its own name from-ast may answer it typed (`parseInt(v)`).
    if (!isFunctionWithBody(declaration)) return !isRealmObject(callee) && facts.lowersDynamic(callee);
    // (#8817) The function's own contract, also of an imported or a nested one, unless the program rewrites its binding.
    return (
      (ts.isFunctionDeclaration(declaration) && callReadsBinding(checker, declaration)) ||
      facts.resultCarries(declaration)
    );
  };
  return {
    callCarries,
    leafLowersDynamic: (node) => (isMember(node) ? memberLowersDynamic(node) : DYNAMIC_KINDS.has(node.kind)),
  };
}

/**
 * The source function declaration with a body that `call` calls directly, if any: not one whose call reads its
 * binding (`callReadsBinding`), nor (L0c) a declaration inside a function, whose binding is the carrier's cell.
 */
export function sourceFunctionCallee(
  checker: ts.TypeChecker,
  call: ts.CallExpression,
): ts.FunctionDeclaration | undefined {
  const callee = checker.getSymbolAtLocation(call.expression)?.valueDeclaration;
  return callee !== undefined &&
    ts.isFunctionDeclaration(callee) &&
    ts.isSourceFile(callee.parent) &&
    callee.body !== undefined &&
    !callReadsBinding(checker, callee)
    ? callee
    : undefined;
}

function isFunctionWithBody(node: ts.Node | undefined): node is ts.FunctionLikeDeclaration {
  return node !== undefined && ts.isFunctionLike(node) && "body" in node && node.body !== undefined;
}

function isMember(node: ts.Expression): node is MemberAccess {
  return ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);
}
