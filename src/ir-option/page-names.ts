// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9553) Where a program may ask an object of its page about members whose names it does not write out. */
import { isDomDeclaration } from "../checker/library-text.js";
import { isStoreTarget } from "../shared/binding-writes.js";
import { anyNode } from "../shared/identifier-positions.js";
import { ts } from "../ts-api.js";

/** (#10225) js2's own checker says `NonPrimitive` of an object that the program or a built-in makes, never of the page's. */
const OWN_OBJECT = ts.TypeFlags.NonPrimitive;
const UNTYPED = ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter;

export const partsOf = (type: ts.Type): readonly ts.Type[] => (type.isUnionOrIntersection() ? type.types : [type]);

const isOfPage = (type: ts.Type): boolean =>
  partsOf(type).some(({ symbol }) => symbol?.declarations?.some(isDomDeclaration));

/** `node.name` or `node[key]`. */
export const isAccess = (node: ts.Node): node is ts.AccessExpression =>
  ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);

/** Functions of `Object` and `Reflect` that find one member of their first argument, or write it. */
const FINDS_MEMBER = new Set(["assign", "hasOwn", "get", "set", "has", "deleteProperty"]);

/** Methods that every object has, and that tell of its own members. */
const TELLS_OF_OWN = new Set(["hasOwnProperty", "propertyIsEnumerable"]);

/** A call `object.name(...)`. */
function methodCall(node: ts.Node) {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return undefined;
  const { expression: object, name } = node.expression;
  return { object, realmObject: ts.isIdentifier(object) ? object.text : "", name: name.text, args: node.arguments };
}

/** Whether `node` may give an object of the program a prototype of the page's: `Object.create(element)`. */
function givesPrototype(node: ts.Node): boolean {
  if (ts.isPropertyAccessExpression(node) && node.name.text === "prototype") return isStoreTarget(node);
  if (!ts.isIdentifier(node) && !ts.isStringLiteralLike(node)) return false;
  if (node.text === "setPrototypeOf" || node.text === "__proto__") return true;
  const call = methodCall(node.parent?.parent);
  return node.text === "create" && call?.args[0]?.kind !== ts.SyntaxKind.NullKeyword;
}

/** The questions about `checker`'s types, for a page whose objects have the members that `isPageMember` knows. */
export function runTimeNames(
  checker: ts.TypeChecker,
  files: readonly ts.SourceFile[],
  isPageMember: (name: string) => boolean,
) {
  const typeOf = (node: ts.Node): ts.Type => checker.getTypeAtLocation(node);
  /** The types that an object may have without naming the page, from which it takes or inherits its members. */
  const unnamed = files.some((file) => anyNode(file, givesPrototype)) ? UNTYPED | OWN_OBJECT : UNTYPED;

  /** A type that the program declares may describe the page's object, as long as it names nothing that none has. */
  const describesPage = (type: ts.Type): boolean => {
    const values = type.getStringIndexType();
    if (values) return (values.flags & UNTYPED) !== 0;
    const isDescription = type.symbol?.declarations?.some(
      (of) => !of.getSourceFile().hasNoDefaultLib && (ts.isInterfaceDeclaration(of) || ts.isTypeLiteralNode(of)),
    );
    return isDescription === true && type.getProperties().every(({ name }) => isPageMember(name));
  };
  const mayBeOfPage = (type: ts.Type): boolean =>
    isOfPage(type) || partsOf(type).some((part) => part.flags & unnamed || describesPage(part));

  /** The type of the object of which `node` finds, writes or deletes one member. */
  const searched = (node: ts.Node): ts.Type | undefined => {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.InKeyword) return typeOf(node.right);
    if (ts.isElementAccessExpression(node)) {
      // A literal names its member without a type query, which can infer the whole receiver file.
      if (ts.isStringLiteralLike(node.argumentExpression)) return;
      const object = typeOf(node.expression);
      if (!(typeOf(node.argumentExpression).flags & ts.TypeFlags.NumberLike)) return object;
      // A number names a member only where the page's object accepts any name.
      return isOfPage(object) && object.getStringIndexType() !== undefined ? object : undefined;
    }
    if (ts.isBindingElement(node))
      return node.propertyName && ts.isComputedPropertyName(node.propertyName) ? typeOf(node.parent) : undefined;
    const call = methodCall(node);
    const isReflective = call && /^(?:Object|Reflect)$/.test(call.realmObject) && FINDS_MEMBER.has(call.name);
    return isReflective && call.args[0] ? typeOf(call.args[0]) : undefined;
  };

  /** The nodes with the types of the objects that `node` asks for their own members. */
  const listed = (node: ts.Node): readonly ts.Node[] => {
    if (ts.isForInStatement(node) || ts.isSpreadAssignment(node)) return [node.expression];
    if (ts.isDeleteExpression(node)) return isAccess(node.expression) ? [node.expression.expression] : [];
    if (ts.isBindingElement(node)) return node.dotDotDotToken ? [node.parent] : [];
    const call = methodCall(node);
    if (!call) return [];
    if (/^(?:Object|Reflect|JSON)$/.test(call.realmObject)) return call.args;
    if (TELLS_OF_OWN.has(call.name)) return [call.object];
    // `Object.prototype.hasOwnProperty.call(object, name)`
    return ts.isPropertyAccessExpression(call.object) && TELLS_OF_OWN.has(call.object.name.text) ? call.args : [];
  };

  /**
   * Whether `node` needs the page's answer about names that the program does not write out. What lists the members of an
   * object without a type, or deletes one by its name, is left out: that is common, and rarely about the page.
   */
  return (node: ts.Node): boolean => {
    const object = searched(node);
    return (object !== undefined && mayBeOfPage(object)) || listed(node).some((of) => isOfPage(typeOf(of)));
  };
}
