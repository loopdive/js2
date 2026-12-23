// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { isStrictContext } from "../../shared/is-strict-function.js";
import { ts } from "../../ts-api.js";
import { isDirectEvalCall } from "../../shared/body-references-own-this.js";
import { isLexicalBindingWrite, isNonReferenceName, skipOuterExpressions } from "../../shared/binding-writes.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrFromAstResolver, ScopeBinding } from "../from-ast.js";
import { irDynamic, irVal, type IrType, type IrValueId } from "../nodes.js";
import { demoteToLegacy, IrUnsupportedError } from "../outcomes.js";

type LexicalForInHead = "tdz" | "value" | "slot" | "cell";

export interface ForInHead<Target> {
  readonly name: ts.Identifier;
  readonly target: Target | undefined;
  readonly lexical?: LexicalForInHead;
  readonly throughRecords?: true;
}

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
      ? lexicalForInHead(stmt, name.text, kind === ts.NodeFlags.Const)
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
function lexicalForInHead(stmt: ts.ForInStatement, name: string, isConst: boolean): LexicalForInHead {
  const receiver = skipOuterExpressions(stmt.expression);
  if (startsWithBindingRead(receiver, name)) return "tdz";
  const references = (node: ts.Node): boolean =>
    ts.isIdentifier(node) && node.text === name && !isNonReferenceName(node);
  const seesUninitialized = (node: ts.Node): true | undefined =>
    references(node) || isDirectEvalCall(node) ? true : ts.forEachChild(node, seesUninitialized);
  if (seesUninitialized(receiver))
    demoteToLegacy("body-shape-rejected", "for-in receiver can observe an uninitialized lexical binding");

  // A direct eval could read or update this environment without naming the head in its caller's AST.
  // Same-named references behind another lexical declaration may conservatively request extra storage.
  let captured = false;
  let written = false;
  function visit(node: ts.Node, nested: boolean): void {
    if (isDirectEvalCall(node)) demoteToLegacy("body-shape-rejected", "direct eval in a lexical for-in body");
    if (ts.isIdentifier(node) && references(node)) {
      captured ||= nested;
      written ||= isLexicalBindingWrite(node);
    }
    ts.forEachChild(node, (child) => visit(child, nested || ts.isFunctionLike(node)));
  }
  visit(stmt.statement, false);
  return isConst ? "value" : captured ? "cell" : written ? "slot" : "value";
}

/** Initialize only after a live key is confirmed. A captured mutable binding gets a new cell on each iteration. */
export function bindLexicalForInKey(
  plan: Exclude<LexicalForInHead, "tdz">,
  name: string,
  key: IrValueId,
  builder: IrFunctionBuilder,
  scope: Map<string, ScopeBinding>,
): void {
  const type = irDynamic();
  if (plan === "cell") {
    const cell = builder.emitRefCellNew(key, type);
    scope.set(name, { kind: "local", value: cell, type: { kind: "boxed", inner: type } });
  } else if (plan === "slot") {
    const storage = { kind: "externref" } as const;
    const slotIndex = builder.declareSlot(name, storage);
    builder.emitSlotWrite(slotIndex, key);
    scope.set(name, { kind: "slot", slotIndex, type: irVal(storage), asType: type });
  } else {
    scope.set(name, { kind: "local", value: key, type });
  }
}

/** #2952, #7106, #7377. The key ABI is externref. A private slot can view it
 * as a host string or as a boxed native string. Direct binding writes need
 * the dynamic carrier itself. An abrupt call target needs no slot or view. */
export function forInKeyCarrier(
  resolver: IrFromAstResolver | undefined,
  privateSlot: boolean,
  requiresDynamic: boolean,
) {
  const hostString = resolver?.resolveString?.()?.kind === "externref";
  const dynamic = !hostString && resolver?.dynamicCarrierIsExternref?.() === true;
  if (requiresDynamic && !dynamic)
    demoteToLegacy("body-shape-rejected", "for-in lexical or with-record binding requires dynamic key representation");
  const asType: IrType | undefined = hostString ? { kind: "string" } : dynamic ? irDynamic() : undefined;
  return { keyType: !privateSlot && dynamic ? irDynamic() : irVal({ kind: "externref" }), asType };
}
