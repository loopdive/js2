// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Which object a member read of the source reaches its member on, as far as the checker's types prove it: the answers
// `programObjects` holds the realm's prototypes by. Nothing checks JavaScript's values against those types, so an
// answer that leaves a prototype out needs a receiver whose value has the type.

import { skipOuterExpressions } from "../../shared/binding-writes.js";
import type { NativeWrapperConstructor } from "../../runtime/contracts/native-realm-catalog.js";
import { ts } from "../../ts-api.js";
import { syntacticAnnotation } from "../functions/effective-type-annotations.js";
import { preparedBindingRewritten } from "../modules/module-binding-script-var.js";
import type { MemberAccess } from "../objects/inherited-member-reads.js";
import { NATIVE_WRAPPER_CONSTRUCTORS, realmConstructorId } from "../program/builtin-prototype-keys.js";

const isLibDeclaration = (declaration: ts.Declaration): boolean => declaration.getSourceFile().hasNoDefaultLib;

/** The declarations `checker` finds of the member `name` names: none where its receiver is untyped. */
const memberDeclarations = (checker: ts.TypeChecker, name: ts.Node): readonly ts.Declaration[] =>
  checker.getSymbolAtLocation(name)?.declarations ?? [];

/**
 * (#8588) Whether `checker` resolves the member `name` names to a property only the program declares, none of the
 * lib's: `programObjects`' `declaresMember`. An untyped receiver resolves no property, a string or a union with one
 * resolves the lib's String member.
 */
export const declaresMemberOf =
  (checker: ts.TypeChecker) =>
  (name: ts.Node): boolean => {
    const declarations = memberDeclarations(checker, name);
    return declarations.length > 0 && !declarations.some(isLibDeclaration);
  };

/** Whether one of `declarations` is a member of an interface in `names`. */
const declaredByInterface = (declarations: readonly ts.Declaration[], names: ReadonlySet<string>): boolean =>
  declarations.some(({ parent }) => ts.isInterfaceDeclaration(parent) && names.has(parent.name.text));

/** The interfaces that declare the members of an iterator and of %Iterator%. */
const ITERATOR_INTERFACES: ReadonlySet<string> = new Set(["Iterator", "IteratorObject", "IteratorConstructor"]);
/**
 * (#8361) Whether the member `name` names may be one of an iterator's or of %Iterator%'s: not where `checker` finds it
 * declared by another type (an Array's `concat`, a String's, a property of the program's). Where the value is an
 * iterator all the same, its call aborts: by name where the program holds the built-in caller, else by a bare
 * `unreachable`.
 */
const mayReadIteratorMember =
  (checker: ts.TypeChecker) =>
  (name: ts.Node): boolean => {
    const declarations = memberDeclarations(checker, name);
    return declarations.length === 0 || declaredByInterface(declarations, ITERATOR_INTERFACES);
  };

/**
 * (#8600) Whether a read of the member `name` names may reach Object.prototype's: `programObjects`' `mayReadRoot`. It
 * does not where the receiver's value has its checked type ({@link holdsItsType}) and that type always has another
 * member of the name.
 */
export const mayReadRootOf =
  (checker: ts.TypeChecker) =>
  (name: ts.MemberName | ts.StringLiteralLike): boolean => {
    const { expression } = name.parent as ts.PropertyAccessExpression | ts.ElementAccessExpression;
    return !holdsItsType(checker, expression) || !hasOwnMember(checker, expression, name);
  };

const PRIMITIVE_FLAGS: Readonly<Record<NativeWrapperConstructor, ts.TypeFlags>> = {
  String: ts.TypeFlags.StringLike,
  Number: ts.TypeFlags.NumberLike,
  Boolean: ts.TypeFlags.BooleanLike,
};
/** The types whose values may be primitives of any kind. */
const ANY_PRIMITIVE = ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Instantiable | ts.TypeFlags.Intersection;

/**
 * (#9167) The wrappers of the primitives the receiver of `access` may be: `programObjects`' `wrappersOf`. An assertion
 * around the receiver says nothing about it. (#9149) None where the key's type is a number, on trust: a primitive's
 * member under a key of another type is the run-time abort by name.
 */
const wrappersOf =
  (checker: ts.TypeChecker) =>
  (access: MemberAccess): readonly NativeWrapperConstructor[] => {
    const key = ts.isElementAccessExpression(access) && checker.getTypeAtLocation(access.argumentExpression);
    if (key && (key.flags & ts.TypeFlags.NumberLike) !== 0) return [];
    const value = access.expression;
    if (!holdsItsType(checker, value)) return NATIVE_WRAPPER_CONSTRUCTORS;
    const type = checker.getTypeAtLocation(skipOuterExpressions(value));
    const flags = (type.isUnion() ? type.types : [type]).reduce((all, member) => all | member.flags, 0);
    return NATIVE_WRAPPER_CONSTRUCTORS.filter((name) => (flags & (PRIMITIVE_FLAGS[name] | ANY_PRIMITIVE)) !== 0);
  };

/** What `programObjects` asks `checker` of a member name and its receiver. */
export const memberOwnersOf = (checker: ts.TypeChecker) => ({
  declaresMember: declaresMemberOf(checker),
  mayReadRoot: mayReadRootOf(checker),
  mayReadIteratorMember: mayReadIteratorMember(checker),
  wrappersOf: wrappersOf(checker),
});

/** Whether every value of `receiver`'s type has the member `name` names before Object.prototype. */
function hasOwnMember(checker: ts.TypeChecker, receiver: ts.Expression, name: ts.Node): boolean {
  // The lib's interfaces leave out the `toString` of an error and of a RegExp.
  const type = checker.getTypeAtLocation(receiver).getSymbol();
  const family = type?.declarations?.every(isLibDeclaration) ? realmConstructorId(type.name)?.family : undefined;
  if (name.getText() === "toString" && (family === "error" || family === "regexp")) return true;
  const member = checker.getSymbolAtLocation(name);
  if (member?.declarations === undefined || (member.flags & ts.SymbolFlags.Optional) !== 0) return false;
  // An assignment (`o.m = f`, `F.prototype.m = f`) declares a member too, and may not have run.
  return member.declarations.every(({ parent }) =>
    ts.isInterfaceDeclaration(parent)
      ? parent.name.text !== "Object"
      : ts.isClassLike(parent) || ts.isObjectLiteralExpression(parent),
  );
}

/**
 * Whether the value of `expression` has the type the checker gives it: it is made right here, a guard or an assignment
 * narrowed an `any` to it, or its binding has a TypeScript annotation or holds nothing but such an initializer. A
 * binding's inferred type is no proof: `var x = [1]; x = {};`, `var x = [1]; var x = {};` and a call `f({})` of
 * `function f(x = 1) {}` all run. Neither is a literal's that spreads another value, whose type may be as wrong, nor
 * `new C()` where `C`, or a class it extends, is such a binding.
 */
function holdsItsType(checker: ts.TypeChecker, expression: ts.Expression, asked: readonly ts.Node[] = []): boolean {
  const value = skipOuterExpressions(expression);
  const holds = (inner: ts.Expression): boolean => holdsItsType(checker, inner, [...asked, value]);
  const inherits = (node: ts.ClassLikeDeclaration): boolean => {
    const base = heritageOf(node);
    return base === undefined || (!asked.includes(node) && holdsItsType(checker, base.expression, [...asked, node]));
  };
  // (#9182) The program may write a class declaration's name.
  const keepsItsClass = (node: ts.ClassDeclaration): boolean =>
    inherits(node) && !(node.name && preparedBindingRewritten(checker, node.name));
  if (ts.isClassExpression(value)) return inherits(value);
  if (ts.isNewExpression(value)) return holds(value.expression);
  if (!ts.isIdentifier(value))
    return ts.isObjectLiteralExpression(value)
      ? !value.properties.some(ts.isSpreadAssignment)
      : ts.isLiteralExpression(value) || ts.isTemplateExpression(value) || MAKES_ITS_VALUE.has(value.kind);
  const symbol = checker.getSymbolAtLocation(value);
  const declaration = symbol?.valueDeclaration;
  if (declaration === undefined) return false;
  if (checker.getTypeOfSymbol(symbol!) === checker.getAnyType()) {
    const made = checker.getTypeAtLocation(value).getSymbol()?.valueDeclaration;
    if (made === undefined || !ts.isClassLike(made)) return true;
    return ts.isClassDeclaration(made) ? keepsItsClass(made) : isOnlyValueOfItsName(made, holds);
  }
  if (ts.isClassDeclaration(declaration)) return keepsItsClass(declaration);
  if (!ts.isVariableDeclaration(declaration) && !ts.isParameter(declaration)) return false;
  // A script's `var Error` merges with the lib's declaration.
  if (symbol!.declarations!.some(isLibDeclaration) && !symbol!.declarations!.every(isLibDeclaration)) return false;
  if (syntacticAnnotation(declaration) !== undefined) return true;
  return (
    ts.isVariableDeclaration(declaration) &&
    ts.isIdentifier(declaration.name) &&
    symbol!.declarations!.length === 1 &&
    declaration.initializer !== undefined &&
    !asked.includes(value) &&
    holds(declaration.initializer) &&
    !preparedBindingRewritten(checker, declaration.name)
  );
}

/** Whether the class expression `made` is what the variable it initializes always holds. */
const isOnlyValueOfItsName = (made: ts.ClassExpression, holds: (name: ts.Expression) => boolean): boolean =>
  ts.isVariableDeclaration(made.parent) && ts.isIdentifier(made.parent.name) && holds(made.parent.name);

const heritageOf = (node: ts.ClassLikeDeclaration): ts.ExpressionWithTypeArguments | undefined =>
  node.heritageClauses?.find(({ token }) => token === ts.SyntaxKind.ExtendsKeyword)?.types[0];

const MAKES_ITS_VALUE: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.ArrayLiteralExpression,
  ts.SyntaxKind.FunctionExpression,
  ts.SyntaxKind.ArrowFunction,
  ts.SyntaxKind.TrueKeyword,
  ts.SyntaxKind.FalseKeyword,
]);
