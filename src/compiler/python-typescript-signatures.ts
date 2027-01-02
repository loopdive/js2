// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9520) Types and signatures of TypeScript as Python would write them, by their text alone. */
import type {
  Annotation,
  Expression,
  Foreign,
  FunctionDefinition,
  Node,
  Parameter,
} from "../../packages/frontend-python/src/syntax.js";
import { ts } from "../ts-api.js";

/** Or why Python cannot use it. */
export type Described<T> = T | string;

const SCALARS: ReadonlyMap<ts.SyntaxKind, string> = new Map([
  [ts.SyntaxKind.NumberKeyword, "float"],
  [ts.SyntaxKind.StringKeyword, "str"],
  [ts.SyntaxKind.BooleanKeyword, "bool"],
]);
const LISTS: ReadonlySet<string> = new Set(["Array", "ReadonlyArray"]);

export class Signatures {
  constructor(
    /** The classes that Python knows, from their names in the file to those in Python. */
    private readonly classes: ReadonlyMap<string, string>,
    /** The name in the Python file that imports what is described. */
    readonly at: Node,
  ) {}

  foreign(name: string, parameters: readonly Parameter[], returns: Annotation, foreign: Foreign): FunctionDefinition {
    return { kind: "function", name, parameters, returns, foreign, body: [], ...this.at };
  }

  /** `first`: the parameters that Python has in front; `returns`: what it returns, if the declaration does not say it. */
  function(
    declaration: ts.FunctionLikeDeclaration,
    name: string,
    first: readonly Parameter[],
    foreign: Foreign,
    returns = this.returned(declaration.type),
  ): Described<FunctionDefinition> {
    if (typeof returns === "string") return returns;
    if (declaration.typeParameters) return "its types have parameters";
    if (isOverloaded(declaration) || !(declaration.body || has(declaration, ts.SyntaxKind.AbstractKeyword)))
      return "it has several signatures or no body";
    const parameters = [...first];
    for (const [index, parameter] of declaration.parameters.entries()) {
      const described = this.parameter(parameter);
      if (described === undefined) {
        // TypeScript's own default holds for this one and for all behind it.
        if (declaration.parameters.slice(index).every(isLeftOut)) break;
        return "a parameter without a default follows one with a default";
      }
      if (typeof described === "string") return described;
      parameters.push(described);
    }
    return this.foreign(name, parameters, returns, foreign);
  }

  /** Undefined for a parameter that a call can leave out, but whose default is no constant that Python could name. */
  private parameter({
    name,
    type,
    initializer,
    questionToken,
    dotDotDotToken,
  }: ts.ParameterDeclaration): Described<Parameter> | undefined {
    const { at } = this;
    if (dotDotDotToken || questionToken) return undefined;
    const standard = initializer && constant(initializer, at);
    if (initializer && !standard) return undefined;
    if (!ts.isIdentifier(name)) return "a parameter without a name";
    const annotation = this.declaredType(type, standard);
    if (!annotation) return `the parameter '${name.text}' has no type`;
    if (typeof annotation === "string") return annotation;
    return { name: name.text, annotation, standard, ...at };
  }

  declaredType(type: ts.TypeNode | undefined, value: Expression | undefined): Described<Annotation> | undefined {
    return type ? this.annotation(type) : value && named(value.kind, this.at);
  }

  private returned(type: ts.TypeNode | undefined): Described<Annotation> {
    if (!type) return "it does not declare what it returns";
    return type.kind === ts.SyntaxKind.VoidKeyword ? nothing(this.at) : this.annotation(type);
  }

  private annotation(type: ts.TypeNode): Described<Annotation> {
    const { at } = this;
    const scalar = SCALARS.get(type.kind);
    if (scalar) return named(scalar, at);
    if (ts.isParenthesizedTypeNode(type)) return this.annotation(type.type);
    if (ts.isTypeOperatorNode(type) && type.operator === READONLY) return this.annotation(type.type);
    if (ts.isArrayTypeNode(type)) return this.list(type.elementType);
    if (ts.isUnionTypeNode(type)) {
      const [some, ...others] = type.types.filter((each) => !isNothing(each));
      const inside = some && !others.length && this.annotation(some);
      if (typeof inside === "string") return inside;
      // Of Python's values only an instance can be None.
      const isInstance = inside && inside.kind === "name" && !SCALARS.has(some!.kind);
      return isInstance ? { kind: "optional", type: inside, ...at } : unsupported(type);
    }
    if (!ts.isTypeReferenceNode(type) || !ts.isIdentifier(type.typeName)) return unsupported(type);
    const { text } = type.typeName;
    if (LISTS.has(text) && type.typeArguments?.length === 1) return this.list(type.typeArguments[0]!);
    const known = this.classes.get(text);
    return known === undefined
      ? `${unsupported(type)}; a class would need an export of the same file, imported in the same statement`
      : named(known, at);
  }

  private list(type: ts.TypeNode): Described<Annotation> {
    const { at } = this;
    const element = type.kind === ts.SyntaxKind.BooleanKeyword ? unsupported(type.parent) : this.annotation(type);
    return typeof element === "string" ? element : { kind: "list", element, ...at };
  }
}

export const READONLY = ts.SyntaxKind.ReadonlyKeyword;
export const has = (node: ts.Node, kind: ts.SyntaxKind): boolean =>
  ts.canHaveModifiers(node) && (ts.getModifiers(node)?.some((modifier) => modifier.kind === kind) ?? false);
export const isPublic = (node: ts.Node): boolean =>
  !has(node, ts.SyntaxKind.PrivateKeyword) &&
  !has(node, ts.SyntaxKind.ProtectedKeyword) &&
  !has(node, ts.SyntaxKind.StaticKeyword);
/** Whether a call can do without the parameter. */
const isLeftOut = ({ initializer, questionToken, dotDotDotToken }: ts.ParameterDeclaration): boolean =>
  Boolean(initializer ?? questionToken ?? dotDotDotToken);
function isOverloaded(declaration: ts.FunctionLikeDeclaration): boolean {
  const { kind, name, parent } = declaration;
  const siblings: readonly ts.Node[] = ts.isClassLike(parent)
    ? parent.members
    : ts.isSourceFile(parent)
      ? parent.statements
      : [];
  const isStatic = has(declaration, ts.SyntaxKind.StaticKeyword);
  const isSame = (other: ts.Node) =>
    other.kind === kind &&
    has(other, ts.SyntaxKind.StaticKeyword) === isStatic &&
    (other as ts.FunctionLikeDeclaration).name?.getText() === name?.getText();
  return siblings.filter(isSame).length > 1;
}
const isNothing = (type: ts.TypeNode): boolean =>
  type.kind === ts.SyntaxKind.UndefinedKeyword ||
  (ts.isLiteralTypeNode(type) && type.literal.kind === ts.SyntaxKind.NullKeyword);

const unsupported = (type: ts.Node): string => `the type '${type.getText()}' has no counterpart`;
export const named = (name: string, at: Node): Annotation => ({
  kind: "name",
  name,
  ...at,
});
export const nothing = (at: Node): Annotation => ({ kind: "none", ...at });

/** A default as Python's constant, whose kind is the name of its type. */
export function constant(
  value: ts.Expression,
  at: Node,
): Extract<Expression, { kind: "float" | "str" | "bool" }> | undefined {
  if (ts.isPrefixUnaryExpression(value) && value.operator === ts.SyntaxKind.MinusToken) {
    const size = constant(value.operand, at);
    return size?.kind === "float" ? { ...size, value: -size.value } : undefined;
  }
  if (ts.isNumericLiteral(value)) return { kind: "float", value: Number(value.text), ...at };
  if (ts.isStringLiteralLike(value)) return { kind: "str", value: value.text, ...at };
  if (value.kind === ts.SyntaxKind.TrueKeyword) return { kind: "bool", value: true, ...at };
  if (value.kind === ts.SyntaxKind.FalseKeyword) return { kind: "bool", value: false, ...at };
  return undefined;
}
