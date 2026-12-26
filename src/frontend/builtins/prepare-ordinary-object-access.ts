// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../typescript.js";
import type { IrType } from "../../ir/core/types.js";
import { resolveOrdinaryObjectClosureSignature } from "../../ir/objects/ordinary-object-closure-signatures.js";
import { deAliasedSymbol } from "../../shared/binding-write-index.js";
import { identifierValueSymbol, isStoreTarget } from "../../shared/binding-writes.js";
import { sourceMayPatchPrototype, sourceNamesReflectiveRoute } from "../../shared/intrinsic-prototype-writes.js";
import { objectLiteralDataPropertyName, setsLiteralPrototype } from "../../shared/property-key-fold.js";
import { outermostTransparent } from "../../shared/transparent-expressions.js";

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
      !setsLiteralPrototype(property),
  );
}

/**
 * (#8668) The one property of `literal` that answers a read of `key`. There is none where a spread, an unknown computed
 * name or a second property may define the key too.
 */
function definitionOf(literal: ts.ObjectLiteralExpression, key: string): ts.ObjectLiteralElementLike | undefined {
  const names = literal.properties.map(({ name }) => (name ? objectLiteralDataPropertyName(name) : null));
  if (names.includes(null)) return undefined;
  const named = literal.properties.filter((property, i) => names[i] === key && !setsLiteralPrototype(property));
  // An accessor pair is one property, and its getter answers.
  const defining = named.some(ts.isGetAccessorDeclaration)
    ? named.filter((property) => !ts.isSetAccessorDeclaration(property))
    : named;
  return defining.length === 1 ? defining[0] : undefined;
}

/**
 * The name `k` of a read `o.k` that neither writes, deletes, calls nor otherwise passes on the property or `o`. A member
 * inside an array or object literal is refused outright: that is where a destructuring assignment target hides.
 */
function plainlyReadMember(reference: ts.Node): string | undefined {
  const access = reference.parent;
  if (!ts.isPropertyAccessExpression(access) || access.expression !== reference || access.questionDotToken)
    return undefined;
  const read = outermostTransparent(access);
  const user = read.parent;
  const passedOn =
    isStoreTarget(read) ||
    ts.isDeleteExpression(user) ||
    (ts.isCallExpression(user) && user.expression === read) ||
    ts.isArrayLiteralExpression(user) ||
    ts.isSpreadElement(user) ||
    ts.isPropertyAssignment(user) ||
    ts.isShorthandPropertyAssignment(user) ||
    ts.isSpreadAssignment(user);
  return passedOn ? undefined : access.name.text;
}

/** What the program's lane decides about the values {@link prepareOrdinaryObjectAccessResolver} plans. */
export interface OrdinaryObjectAccessLane {
  /** Whether `expression` stores the dynamic value (#7354 W). */
  readonly carries: (expression: ts.Expression) => boolean;
  /** (#8668) Whether `getter` may return the dynamic value. The IR finds it: this file may not import from there. */
  readonly returnsDynamic: (getter: ts.GetAccessorDeclaration) => boolean;
  /** Whether the local `declaration` lives in the dynamic carrier (#7354 L0c). */
  readonly needsDynamicCarrier: (declaration: ts.VariableDeclaration) => boolean;
  /** (#8067) Whether the realm owns the program's literals: only the native dynamic lane has one. */
  readonly realmOwnsLiterals: boolean;
  /** (#8369) Whether `literal` is laid out as a number vector, which the realm does not own. */
  readonly isNumberVector: (literal: ts.ArrayLiteralExpression) => boolean;
  /** (#9433) Whether `literal` is a struct, whose members only the sealed sites read. */
  readonly isStruct: (literal: ts.ObjectLiteralExpression) => boolean;
}

export interface OrdinaryObjectAccess {
  /** The plan of the member read `expression`, computed at each call. */
  readonly preparedOrdinaryPropertyRead: (
    expression: ts.PropertyAccessExpression,
  ) => PreparedOrdinaryPropertyRead | undefined;
  readonly preparedRealmLiteral: (literal: ts.ObjectLiteralExpression | ts.ArrayLiteralExpression) => boolean;
}

/** Exact source intent only. The packet's actual object/descriptor/Get graph grants runtime authority. */
export function prepareOrdinaryObjectAccessResolver(
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
  {
    carries,
    returnsDynamic,
    needsDynamicCarrier,
    realmOwnsLiterals,
    isNumberVector,
    isStruct,
  }: OrdinaryObjectAccessLane,
): OrdinaryObjectAccess {
  // (#8668) A key an object lacks may be a getter's on Object.prototype, which gets the object as `this`.
  const inheritsGetters = sourceFiles.some(
    (file) => sourceMayPatchPrototype(file, "Object") || sourceNamesReflectiveRoute(file),
  );
  /** `reference`, to the value of `literal`, only reads one of its members. */
  const onlyReads = (reference: ts.Node, literal: ts.Expression | undefined): boolean => {
    const key = plainlyReadMember(reference);
    const defines = (name: string): boolean =>
      literal !== undefined && ts.isObjectLiteralExpression(literal) && definitionOf(literal, name) !== undefined;
    return key !== undefined && (!inheritsGetters || defines(key));
  };
  /** (#8668) The code of `literal`'s members does with `this` and `super` only what {@link onlyReads} allows. */
  const membersOnlyRead = (literal: ts.ObjectLiteralExpression): boolean => {
    const reaches = (node: ts.Node): boolean =>
      node.kind === ts.SyntaxKind.ThisKeyword || node.kind === ts.SyntaxKind.SuperKeyword
        ? !onlyReads(node, literal)
        : ts.forEachChild(node, reaches) === true;
    return !reaches(literal);
  };
  // (#7354 O1) The symbols the program's sources use as more than their declaration's name, an import or export of it
  // and the receiver of a plain member read, gathered once.
  let usedOtherwise: Set<ts.Symbol> | undefined;
  const onlyMembersRead = (symbol: ts.Symbol): boolean => {
    if (!usedOtherwise) {
      const found = new Set<ts.Symbol>();
      const collect = (node: ts.Node): void => {
        // An import or export of the binding uses it nowhere: its uses in the other file count there.
        if (ts.isImportSpecifier(node) || ts.isExportSpecifier(node)) return;
        if (ts.isIdentifier(node)) {
          const target = deAliasedSymbol(checker, identifierValueSymbol(checker, node));
          const declaration = target?.valueDeclaration;
          const value = declaration && ts.isVariableDeclaration(declaration) ? declaration.initializer : undefined;
          if (target && ts.getNameOfDeclaration(declaration) !== node && !onlyReads(node, value)) found.add(target);
        }
        ts.forEachChild(node, collect);
      };
      sourceFiles.forEach(collect);
      usedOtherwise = found;
    }
    return !usedOtherwise.has(symbol);
  };
  /**
   * The literal behind a receiver whose property values the checker types exactly: an accessor literal bound to a
   * `const`, or (#7354 O1) a function's data-only literal. Its binding is only ever read as `o.k`, so no property is
   * written, deleted or redefined after the literal defined it.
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
    if (!onlyMembersRead(symbol!)) return undefined;
    if (literal.properties.some(isAccessor))
      return declaration.parent.flags & ts.NodeFlags.Const && membersOnlyRead(literal) ? literal : undefined;
    // (#7354 O2) A binding outside any function is a module binding: a script `var` holds its object in the dynamic
    // home, whose reads are the dynamic member read. (#7354 L0c) So does a local in the dynamic carrier: the cell a
    // `var` shares with its closures, which holds `undefined` until the literal is stored.
    return isDataOnlyLiteral(literal) &&
      ts.findAncestor(declaration, ts.isFunctionLike) !== undefined &&
      !needsDynamicCarrier(declaration)
      ? literal
      : undefined;
  };
  // (#7354 W) The checker types a property from the value the literal stores (`{ p: n }` is `number`) or its getter
  // returns, but that value may be the dynamic one (`n` read from its dynamic home before its initializer runs): such
  // a read keeps the dynamic member read.
  const holdsDynamic = (property: ts.ObjectLiteralElementLike): boolean => {
    if (ts.isPropertyAssignment(property)) return carries(property.initializer);
    if (ts.isShorthandPropertyAssignment(property)) return carries(property.name);
    return !ts.isGetAccessorDeclaration(property) || returnsDynamic(property);
  };
  const resultType = (node: ts.PropertyAccessExpression, property: ts.ObjectLiteralElementLike): IrType | undefined => {
    const type = checker.getTypeAtLocation(node);
    const parts = type.isUnion() ? type.types : [type];
    const isPrimitive = (kind: ts.TypeFlags): boolean =>
      parts.length > 0 && parts.every((part) => (part.flags & kind) !== 0) && !holdsDynamic(property);
    // These are logical result intentions. The keyed descriptor/return proof
    // must authenticate them before physical allocation; checker types alone
    // do not grant either the Boolean payload read or callable projection.
    if (isPrimitive(ts.TypeFlags.NumberLike)) return F64;
    if (isPrimitive(ts.TypeFlags.BooleanLike)) return BOOLEAN;
    if (!ts.isGetAccessorDeclaration(property)) return undefined;
    const signature = resolveOrdinaryObjectClosureSignature(checker, property);
    return signature.kind === "supported" && signature.signature.returnType?.kind === "callable"
      ? signature.signature.returnType
      : undefined;
  };
  return Object.freeze({
    preparedOrdinaryPropertyRead(expression: ts.PropertyAccessExpression) {
      const { name, questionDotToken } = expression;
      if (questionDotToken || !ts.isIdentifier(name) || !sourceFiles.includes(expression.getSourceFile()))
        return undefined;
      const literal = ordinaryLiteral(expression.expression);
      const property = literal && !isStruct(literal) && definitionOf(literal, name.text);
      const result = property ? resultType(expression, property) : undefined;
      return result && Object.freeze({ key: name.text, resultType: result });
    },
    // (#7354 O1, #7579) The Prepared backend has no closed object struct and no vec: every literal it owns is the
    // realm's, an ordinary object or an array. (#8067) Only the native dynamic lane has a realm to own it; on
    // another lane the literal keeps its typed lowering, which refuses a literal the lane cannot represent (linear
    // has no struct or vec for it: `IrUnsupportedError` in `from-ast.ts`, the unit's abort body).
    preparedRealmLiteral(literal: ts.ObjectLiteralExpression | ts.ArrayLiteralExpression) {
      return (
        realmOwnsLiterals &&
        sourceFiles.includes(literal.getSourceFile()) &&
        !(ts.isArrayLiteralExpression(literal) && isNumberVector(literal))
      );
    },
  });
}
