// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../typescript.js";
import type { IrType } from "../../ir/core/types.js";
import { resolveOrdinaryObjectClosureSignature } from "../../ir/objects/ordinary-object-closure-signatures.js";
import { objectLiteralDataPropertyName } from "../../shared/property-key-fold.js";

export interface PreparedOrdinaryPropertyRead {
  readonly key: string;
  readonly resultType: IrType;
}

const F64: IrType = Object.freeze({ kind: "val", val: Object.freeze({ kind: "f64" }) });
const BOOLEAN: IrType = Object.freeze({ kind: "val", val: Object.freeze({ kind: "i32", boolean: true }) });

const isAccessor = (property: ts.ObjectLiteralElementLike): boolean =>
  ts.isGetAccessorDeclaration(property) || ts.isSetAccessorDeclaration(property);

/**
 * (#7354 O1) Every member is a statically named data property (a `__proto__` member sets the prototype instead): its
 * value is the literal's own initializer.
 */
function isDataOnlyLiteral(literal: ts.ObjectLiteralExpression): boolean {
  return literal.properties.every(
    (property) =>
      (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) &&
      objectLiteralDataPropertyName(property.name) !== null &&
      !(ts.isPropertyAssignment(property) && objectLiteralDataPropertyName(property.name) === "__proto__"),
  );
}

/**
 * A read `o.k` that neither writes, deletes, calls nor otherwise passes on the property or `o`. A member inside an
 * array or object literal is refused outright: that is where a destructuring assignment target hides.
 */
function isPlainMemberRead(reference: ts.Identifier): boolean {
  const access = reference.parent;
  if (!ts.isPropertyAccessExpression(access) || access.expression !== reference || access.questionDotToken)
    return false;
  let outer: ts.Node = access;
  while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
  const user = outer.parent;
  const step = (unary: ts.Node) =>
    (ts.isPrefixUnaryExpression(unary) || ts.isPostfixUnaryExpression(unary)) &&
    (unary.operator === ts.SyntaxKind.PlusPlusToken || unary.operator === ts.SyntaxKind.MinusMinusToken);
  const assigned =
    ts.isBinaryExpression(user) &&
    user.left === outer &&
    user.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
    user.operatorToken.kind <= ts.SyntaxKind.LastAssignment;
  return !(
    assigned ||
    step(user) ||
    ts.isDeleteExpression(user) ||
    (ts.isCallExpression(user) && user.expression === outer) ||
    ((ts.isForInStatement(user) || ts.isForOfStatement(user)) && user.initializer === outer) ||
    ts.isArrayLiteralExpression(user) ||
    ts.isSpreadElement(user) ||
    ts.isPropertyAssignment(user) ||
    ts.isShorthandPropertyAssignment(user) ||
    ts.isSpreadAssignment(user)
  );
}

/** What the program's lane decides about the values {@link prepareOrdinaryObjectAccessResolver} plans. */
export interface OrdinaryObjectAccessLane {
  /** Whether `expression` stores the dynamic value (#7354 W). */
  readonly carries: (expression: ts.Expression) => boolean;
  /** Whether the local `declaration` lives in the dynamic carrier (#7354 L0c). */
  readonly needsDynamicCarrier: (declaration: ts.VariableDeclaration) => boolean;
  /** (#8067) Whether the realm owns the program's literals: only the native dynamic lane has one. */
  readonly realmOwnsLiterals: boolean;
  /** (#8369) Whether `literal` is laid out as a number vector, which the realm does not own. */
  readonly isNumberVector: (literal: ts.ArrayLiteralExpression) => boolean;
}

/** Exact source intent only. The packet's actual object/descriptor/Get graph grants runtime authority. */
export function prepareOrdinaryObjectAccessResolver(
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
  declarationOrStatements: ts.FunctionLikeDeclaration | readonly ts.Statement[],
  { carries, needsDynamicCarrier, realmOwnsLiterals, isNumberVector }: OrdinaryObjectAccessLane,
): {
  readonly preparedOrdinaryPropertyRead: (
    expression: ts.PropertyAccessExpression,
  ) => PreparedOrdinaryPropertyRead | undefined;
  readonly preparedRealmLiteral: (literal: ts.ObjectLiteralExpression | ts.ArrayLiteralExpression) => boolean;
} {
  const plans = new WeakMap<ts.PropertyAccessExpression, PreparedOrdinaryPropertyRead>();
  const roots: readonly ts.Node[] =
    "kind" in declarationOrStatements ? [declarationOrStatements] : declarationOrStatements;
  // (#7354 O1) Every reference to a symbol in the program's sources, gathered once.
  let references: Map<ts.Symbol, ts.Identifier[]> | undefined;
  const referencesOf = (symbol: ts.Symbol): readonly ts.Identifier[] => {
    if (!references) {
      const found = new Map<ts.Symbol, ts.Identifier[]>();
      const collect = (node: ts.Node): void => {
        if (ts.isIdentifier(node)) {
          // `{ o }` names the property it defines; the binding it reads is the shorthand's value symbol.
          const target =
            ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
              ? checker.getShorthandAssignmentValueSymbol(node.parent)
              : checker.getSymbolAtLocation(node);
          const known = target && found.get(target);
          if (known) known.push(node);
          else if (target) found.set(target, [node]);
        }
        ts.forEachChild(node, collect);
      };
      sourceFiles.forEach(collect);
      references = found;
    }
    return references.get(symbol) ?? [];
  };
  /**
   * The literal behind a receiver whose property values the checker types exactly: an accessor literal bound to a
   * `const`, or (#7354 O1) a function's data-only literal whose binding is only ever read as `o.k`, so no property is
   * written after the literal stored it.
   */
  const ordinaryLiteral = (expression: ts.Expression): ts.ObjectLiteralExpression | undefined => {
    // The literal itself as the receiver: its members are its own initializers.
    if (ts.isObjectLiteralExpression(expression)) return expression;
    if (!ts.isIdentifier(expression)) return undefined;
    const symbol = checker.getSymbolAtLocation(expression);
    const declaration = symbol?.valueDeclaration;
    if (
      !declaration ||
      !ts.isVariableDeclaration(declaration) ||
      !ts.isIdentifier(declaration.name) ||
      !sourceFiles.includes(declaration.getSourceFile()) ||
      !ts.isVariableDeclarationList(declaration.parent) ||
      !declaration.initializer ||
      !ts.isObjectLiteralExpression(declaration.initializer)
    )
      return undefined;
    const literal = declaration.initializer;
    if (literal.properties.some(isAccessor)) return declaration.parent.flags & ts.NodeFlags.Const ? literal : undefined;
    // (#7354 O2) A binding outside any function is a module binding: a script `var` holds its object in the dynamic
    // home, whose reads are the dynamic member read. (#7354 L0c) So does a local in the dynamic carrier: the cell a
    // `var` shares with its closures, which holds `undefined` until the literal is stored.
    return isDataOnlyLiteral(literal) &&
      ts.findAncestor(declaration, ts.isFunctionLike) !== undefined &&
      !needsDynamicCarrier(declaration) &&
      referencesOf(symbol!).every((reference) => reference === declaration.name || isPlainMemberRead(reference))
      ? literal
      : undefined;
  };
  // (#7354 W) The checker types a property from the value the literal stores (`{ p: n }` is `number`), but that value
  // may be the dynamic one (`n` read from its dynamic home before its initializer runs): such a read keeps the
  // dynamic member read.
  const storesDynamic = (literal: ts.ObjectLiteralExpression, key: string): boolean =>
    literal.properties.some(
      (property) =>
        (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) &&
        (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) &&
        property.name.text === key &&
        carries(ts.isPropertyAssignment(property) ? property.initializer : property.name),
    );
  const visit = (node: ts.Node): void => {
    const literal =
      ts.isPropertyAccessExpression(node) && !node.questionDotToken ? ordinaryLiteral(node.expression) : undefined;
    if (
      literal &&
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.name) &&
      !storesDynamic(literal, node.name.text)
    ) {
      const type = checker.getTypeAtLocation(node);
      const parts = type.isUnion() ? type.types : [type];
      // These are logical result intentions. The keyed descriptor/return proof
      // must authenticate them before physical allocation; checker types alone
      // do not grant either the Boolean payload read or callable projection.
      if (parts.length > 0 && parts.every((part) => (part.flags & ts.TypeFlags.NumberLike) !== 0)) {
        plans.set(node, Object.freeze({ key: node.name.text, resultType: F64 }));
      } else if (parts.length > 0 && parts.every((part) => (part.flags & ts.TypeFlags.BooleanLike) !== 0)) {
        plans.set(node, Object.freeze({ key: node.name.text, resultType: BOOLEAN }));
      } else {
        const getters = literal.properties.filter(
          (property): property is ts.GetAccessorDeclaration =>
            ts.isGetAccessorDeclaration(property) &&
            ts.isIdentifier(property.name) &&
            property.name.text === node.name.text,
        );
        const signature =
          getters.length === 1 ? resolveOrdinaryObjectClosureSignature(checker, getters[0]!) : undefined;
        if (signature?.kind === "supported" && signature.signature.returnType?.kind === "callable")
          plans.set(node, Object.freeze({ key: node.name.text, resultType: signature.signature.returnType }));
      }
    }
    ts.forEachChild(node, visit);
  };
  const owned = roots.every((root) => sourceFiles.includes(root.getSourceFile()));
  if (owned) roots.forEach(visit);
  return Object.freeze({
    preparedOrdinaryPropertyRead(expression: ts.PropertyAccessExpression) {
      return plans.get(expression);
    },
    // (#7354 O1, #7579) The Prepared backend has no closed object struct and no vec: every literal it owns is the
    // realm's, an ordinary object or an array. (#8067) Only the native dynamic lane has a realm to own it; on
    // another lane the literal keeps its typed lowering, which refuses a literal the lane cannot represent (linear
    // has no struct or vec for it: `IrUnsupportedError` in `from-ast.ts`, the unit's abort body).
    preparedRealmLiteral(literal: ts.ObjectLiteralExpression | ts.ArrayLiteralExpression) {
      return (
        realmOwnsLiterals &&
        owned &&
        sourceFiles.includes(literal.getSourceFile()) &&
        !(ts.isArrayLiteralExpression(literal) && isNumberVector(literal))
      );
    },
  });
}
