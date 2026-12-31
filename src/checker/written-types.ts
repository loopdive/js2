// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9896) What a type annotation says a value is, read from the annotation itself: names are looked up, and no type of
 * any value is inferred. An annotation is a hint. What it says is what the author expects, which a value may not keep.
 */
import { aliasedSymbolAt } from "../shared/aliased-symbol.js";
import type { FoundType } from "../shared/found-types.js";
import { ts } from "../ts-api.js";

/** `void` is a result that nobody is to read. */
export type WrittenKind = FoundType | "symbol" | "void";

/** What a value may be, or `undefined` where the annotation leaves that open, as `any` does. */
export type WrittenKinds = ReadonlySet<WrittenKind> | undefined;

/** The arguments that type parameters stand for, each with the arguments of the place that wrote it. */
type Arguments = ReadonlyMap<ts.Symbol, Written>;
interface Written {
  readonly node: ts.TypeNode;
  readonly args: Arguments;
}

const { SyntaxKind, SymbolFlags } = ts;

const KEYWORDS: ReadonlyMap<ts.SyntaxKind, readonly WrittenKind[]> = new Map<ts.SyntaxKind, readonly WrittenKind[]>([
  [SyntaxKind.NumberKeyword, ["number"]],
  [SyntaxKind.StringKeyword, ["string"]],
  [SyntaxKind.BooleanKeyword, ["boolean"]],
  [SyntaxKind.BigIntKeyword, ["bigint"]],
  [SyntaxKind.SymbolKeyword, ["symbol"]],
  [SyntaxKind.UndefinedKeyword, ["undefined"]],
  [SyntaxKind.VoidKeyword, ["void"]],
  [SyntaxKind.NeverKeyword, []],
  [SyntaxKind.ObjectKeyword, ["object", "function"]],
  [SyntaxKind.ThisType, ["object"]],
  [SyntaxKind.ArrayType, ["object"]],
  [SyntaxKind.TupleType, ["object"]],
  [SyntaxKind.FunctionType, ["function"]],
  [SyntaxKind.ConstructorType, ["function"]],
  [SyntaxKind.TemplateLiteralType, ["string"]],
]);

const LITERALS: ReadonlyMap<ts.SyntaxKind, WrittenKind> = new Map<ts.SyntaxKind, WrittenKind>([
  [SyntaxKind.StringLiteral, "string"],
  [SyntaxKind.NoSubstitutionTemplateLiteral, "string"],
  [SyntaxKind.NumericLiteral, "number"],
  [SyntaxKind.BigIntLiteral, "bigint"],
  [SyntaxKind.TrueKeyword, "boolean"],
  [SyntaxKind.FalseKeyword, "boolean"],
  [SyntaxKind.NullKeyword, "null"],
]);

const isMissing = (kind: WrittenKind): boolean => kind === "null" || kind === "undefined" || kind === "void";
const isPrimitive = (kind: WrittenKind): boolean => kind !== "object" && kind !== "function";

/** `{}`, which every value but `null` and `undefined` has. */
const isAnyPresent = (node: ts.TypeNode): boolean => ts.isTypeLiteralNode(node) && node.members.length === 0;

const kindOfMembers = (members: readonly ts.Node[]): WrittenKind =>
  members.some((member) => ts.isCallSignatureDeclaration(member) || ts.isConstructSignatureDeclaration(member))
    ? "function"
    : "object";

/** Reads annotations of the program of `checker`, which it asks only what a name stands for. */
export function writtenTypes(checker: ts.TypeChecker): (annotation: ts.TypeNode) => WrittenKinds {
  /** `open` holds the aliases being read: one that leads to itself says nothing. */
  const read = ({ node, args }: Written, open: ReadonlySet<ts.Symbol>): WrittenKinds => {
    const inner = (part: ts.TypeNode): WrittenKinds => read({ node: part, args }, open);
    const keyword = KEYWORDS.get(node.kind);
    if (keyword) return new Set(keyword);
    if (ts.isParenthesizedTypeNode(node)) return inner(node.type);
    if (ts.isLiteralTypeNode(node)) return literal(node.literal);
    if (ts.isUnionTypeNode(node)) return united(node.types.map(inner));
    if (ts.isIntersectionTypeNode(node))
      return intersected(node.types.filter((part) => !isAnyPresent(part)).map(inner), node.types.some(isAnyPresent));
    if (ts.isTypeLiteralNode(node)) return isAnyPresent(node) ? undefined : new Set([kindOfMembers(node.members)]);
    if (ts.isTypePredicateNode(node)) return new Set([node.assertsModifier ? "void" : "boolean"]);
    if (ts.isTypeOperatorNode(node)) {
      if (node.operator === SyntaxKind.KeyOfKeyword) return undefined;
      return inner(node.type);
    }
    return ts.isTypeReferenceNode(node) ? named({ node, args }, open) : undefined;
  };

  const named = (
    { node, args }: { readonly node: ts.TypeReferenceNode; readonly args: Arguments },
    open: ReadonlySet<ts.Symbol>,
  ): WrittenKinds => {
    const symbol = aliasedSymbolAt(checker, node.typeName);
    if (!symbol || open.has(symbol)) return undefined;
    const argument = args.get(symbol);
    if (argument) return read(argument, open);
    const declarations = symbol.declarations ?? [];
    if (symbol.flags & SymbolFlags.Enum) return united(declarations.filter(ts.isEnumDeclaration).map(ofEnum));
    if (symbol.flags & SymbolFlags.EnumMember) return ofMember(declarations[0] as ts.EnumMember);
    if (symbol.flags & (SymbolFlags.Interface | SymbolFlags.Class)) return new Set([kindOfInterface(symbol)]);
    const alias = declarations.find(ts.isTypeAliasDeclaration);
    if (!alias) return undefined;
    return read({ node: alias.type, args: argumentsOf(alias, { node, args }) }, new Set(open).add(symbol));
  };

  const argumentsOf = (
    { typeParameters }: ts.TypeAliasDeclaration,
    use: { readonly node: ts.TypeReferenceNode; readonly args: Arguments },
  ): Arguments => {
    const args = new Map<ts.Symbol, Written>();
    typeParameters?.forEach(({ name, default: missing }, index) => {
      const parameter = checker.getSymbolAtLocation(name);
      const given = use.node.typeArguments?.[index];
      if (parameter && given) args.set(parameter, { node: given, args: use.args });
      else if (parameter && missing) args.set(parameter, { node: missing, args });
    });
    return args;
  };
  return (node) => read({ node, args: new Map() }, new Set());
}

function literal(node: ts.LiteralTypeNode["literal"]): WrittenKinds {
  const kind = LITERALS.get(ts.isPrefixUnaryExpression(node) ? node.operand.kind : node.kind);
  return kind && new Set([kind]);
}

/** Of a value that is one of the `parts`. */
function united(parts: readonly WrittenKinds[]): WrittenKinds {
  const kinds = new Set<WrittenKind>();
  for (const part of parts) {
    if (!part) return undefined;
    for (const kind of part) kinds.add(kind);
  }
  return kinds;
}

/** Of a value that is all of the `parts`. A primitive that is an object too is one with a name, `string & { id: 1 }`. */
function intersected(parts: readonly WrittenKinds[], isPresent: boolean): WrittenKinds {
  const known = parts.filter((part) => part !== undefined);
  if (known.length === 0) return undefined;
  const of =
    known.find((part) => [...part].every(isPrimitive)) ?? known.find((part) => part.has("function")) ?? known[0]!;
  return new Set([...of].filter((kind) => !isPresent || !isMissing(kind)));
}

/** A class is the type of its instances. */
function kindOfInterface(symbol: ts.Symbol): WrittenKind {
  if (symbol.flags & SymbolFlags.Class) return "object";
  if (symbol.name === "Function") return "function";
  return kindOfMembers((symbol.declarations ?? []).filter(ts.isInterfaceDeclaration).flatMap(({ members }) => members));
}

const ofEnum = ({ members }: ts.EnumDeclaration): WrittenKinds => united(members.map(ofMember));

/** A member that is no text is a number, also a computed one. */
const ofMember = ({ initializer }: ts.EnumMember): WrittenKinds =>
  new Set([initializer && isText(initializer) ? "string" : "number"]);

const isText = (node: ts.Expression): boolean =>
  ts.isStringLiteralLike(node) ||
  ts.isTemplateExpression(node) ||
  (ts.isParenthesizedExpression(node) && isText(node.expression)) ||
  (ts.isBinaryExpression(node) && (isText(node.left) || isText(node.right)));
