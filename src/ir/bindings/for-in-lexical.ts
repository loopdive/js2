// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { isStrictContext } from "../../shared/is-strict-function.js";
import { ts } from "../../ts-api.js";
import { isDirectEvalCall } from "../../shared/body-references-own-this.js";
import { isNonReferenceName, skipOuterExpressions } from "../../shared/binding-writes.js";
import { demoteToLegacy, IrUnsupportedError } from "../outcomes.js";

/** The head's `let` or `const`, bound afresh for each key, or "tdz" where the receiver throws on reading it. */
type LexicalForInHead = "tdz" | { readonly declaration: ts.VariableDeclaration; readonly isConst: boolean };

/**
 * How a for-in head takes each key: a name (its binding `target`, a `lexical` declaration, or the loop's own slot where
 * it names none), (#9046) any other `target` of an assignment, a name the `with` records may hold among them, or (#8346)
 * a web-compat `call`, evaluated and then thrown on.
 */
export type ForInHead<Target> =
  | {
      readonly kind: "name";
      readonly name: ts.Identifier;
      readonly target: Target | undefined;
      readonly lexical?: LexicalForInHead;
    }
  | { readonly kind: "target"; readonly target: ts.Expression }
  | { readonly kind: "call"; readonly call: ts.CallExpression };

/** The shared declaration shape. Only the Prepared producer can supply lexical heads. */
export function forInDeclaration(
  stmt: ts.ForInStatement,
  list: ts.VariableDeclarationList,
  prepared: boolean,
  funcName: string,
) {
  const declaration = list.declarations[0];
  if (
    !declaration ||
    list.declarations.length !== 1 ||
    !ts.isIdentifier(declaration.name) ||
    (declaration.initializer && (!prepared || list.flags & ts.NodeFlags.BlockScoped || isStrictContext(stmt)))
  ) {
    if (prepared)
      throw new IrUnsupportedError(
        "body-shape-rejected",
        "build",
        `ir/from-ast: for-in head is not a plain declaration (${funcName})`,
      );
    // invariant (producer-promise): the ordinary selector validated this declaration before lowering.
    throw new Error(`ir/from-ast: for-in head shape drift in ${funcName}`);
  }
  const name = declaration.name;
  const kind = list.flags & ts.NodeFlags.BlockScoped;
  const lexical =
    prepared && (kind === ts.NodeFlags.Let || kind === ts.NodeFlags.Const)
      ? lexicalForInHead(stmt, declaration, name.text, kind === ts.NodeFlags.Const)
      : undefined;
  return { declaration, name, lexical };
}

/** The first value read in these receivers has no preceding observable operation. */
function startsWithBindingRead(expression: ts.Expression, name: string): boolean {
  const expr = skipOuterExpressions(expression);
  if (ts.isIdentifier(expr)) return expr.text === name;
  if (ts.isTypeOfExpression(expr)) return startsWithBindingRead(expr.expression, name);
  if (!ts.isObjectLiteralExpression(expr)) return false;
  const first = expr.properties[0];
  if (!first) return false;
  if (ts.isShorthandPropertyAssignment(first)) return first.name.text === name;
  return (
    ts.isPropertyAssignment(first) &&
    !ts.isComputedPropertyName(first.name) &&
    startsWithBindingRead(first.initializer, name)
  );
}

/** ForIn/OfHeadEvaluation creates an uninitialized binding for the receiver. Its environment is never initialized. */
function lexicalForInHead(
  stmt: ts.ForInStatement,
  declaration: ts.VariableDeclaration,
  name: string,
  isConst: boolean,
): LexicalForInHead {
  const receiver = skipOuterExpressions(stmt.expression);
  if (startsWithBindingRead(receiver, name)) return "tdz";
  const references = (node: ts.Node): boolean =>
    ts.isIdentifier(node) && node.text === name && !isNonReferenceName(node);
  const seesUninitialized = (node: ts.Node): true | undefined =>
    references(node) || isDirectEvalCall(node) ? true : ts.forEachChild(node, seesUninitialized);
  if (seesUninitialized(receiver))
    demoteToLegacy("body-shape-rejected", "for-in receiver can observe an uninitialized lexical binding");

  // A direct eval could read or update this environment without naming the head in its caller's AST.
  const callsEval = (node: ts.Node): boolean =>
    isDirectEvalCall(node) || (ts.forEachChild(node, (child) => callsEval(child) || undefined) ?? false);
  if (callsEval(stmt.statement)) demoteToLegacy("body-shape-rejected", "direct eval in a lexical for-in body");
  return { declaration, isConst };
}
