// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10009) The type that an annotation names, as far as a function's caller has to know it: the primitive types a value
 * may have, whether it is a function, which typed array, and what a promise resolves to.
 */
import { ts } from "../ts-api.js";
import { ANY, FOUND_TYPES, keywordType, LIBRARY_OBJECT, objectType, unionType, VOID } from "./own-types.js";
import { type WrittenKind, writtenTypes } from "./written-types.js";

const OF_KIND: Readonly<Record<WrittenKind, ts.Type>> = {
  ...FOUND_TYPES,
  object: LIBRARY_OBJECT,
  symbol: objectType("symbol", {}),
  void: VOID,
};

/** What a comment means by the name of a wrapper object: `{Number} x` is a number. */
const WRAPPERS: ReadonlyMap<string, ts.Type> = new Map([
  ["Number", FOUND_TYPES.number],
  ["String", FOUND_TYPES.string],
  ["Boolean", FOUND_TYPES.boolean],
]);

/** `signatureOf` makes the signature of a function type, `ofValue` says the type of the variable that `typeof x` names. */
export function annotationTypes(
  checker: Pick<ts.TypeChecker, "getSymbolAtLocation" | "getAliasedSymbol">,
  signatureOf: (declaration: ts.SignatureDeclaration) => ts.Signature,
  ofValue: (name: ts.EntityName) => ts.Type,
): (annotation: ts.TypeNode) => ts.Type {
  const kindsOf = writtenTypes(checker as ts.TypeChecker);
  /** `open` holds the aliases being read: one that leads to itself says nothing. */
  const read = (node: ts.TypeNode, open: ReadonlySet<ts.Symbol>): ts.Type => {
    const keyword = keywordType(node);
    if (keyword) return keyword;
    if (ts.isParenthesizedTypeNode(node)) return read(node.type, open);
    if (ts.isUnionTypeNode(node)) return unionType(node.types.map((part) => read(part, open)));
    if (ts.isTypeQueryNode(node)) return ofValue(node.exprName);
    if (ts.isFunctionTypeNode(node)) return objectType("Function", { calls: [signatureOf(node)] });
    if (ts.isTypeLiteralNode(node)) return ofMembers("object", node.members);
    return (ts.isTypeReferenceNode(node) && named(node, open)) || ofKinds(node);
  };
  const ofMembers = (name: string, members: readonly ts.TypeElement[], symbol?: ts.Symbol): ts.Type =>
    objectType(name, {
      symbol,
      calls: members.filter(ts.isCallSignatureDeclaration).map(signatureOf),
      constructs: members.filter(ts.isConstructSignatureDeclaration).map(signatureOf),
    });
  const ofKinds = (node: ts.TypeNode): ts.Type => {
    const kinds = kindsOf(node);
    return kinds ? unionType([...kinds].map((kind) => OF_KIND[kind])) : ANY;
  };
  const named = ({ typeName, typeArguments }: ts.TypeReferenceNode, open: ReadonlySet<ts.Symbol>) => {
    const found = checker.getSymbolAtLocation(typeName);
    const symbol = found && checker.getAliasedSymbol(found);
    if (!symbol || open.has(symbol)) return undefined;
    const inComment = typeName.flags & ts.NodeFlags.JSDoc ? WRAPPERS.get(symbol.name) : undefined;
    if (inComment) return inComment;
    const declarations = symbol.declarations ?? [];
    const typedef = declarations.find(ts.isJSDocTypedefTag)?.typeExpression;
    if (typedef && ts.isJSDocTypeExpression(typedef)) return read(typedef.type, new Set(open).add(symbol));
    const alias = declarations.find(ts.isTypeAliasDeclaration);
    // What one with parameters names, its use has to tell.
    if (alias) return alias.typeParameters ? undefined : ofAlias(symbol, alias, open);
    const [resolved] = typeArguments ?? [];
    if (resolved && /^Promise(?:Like)?$/.test(symbol.name))
      return objectType(symbol.name, { symbol, awaited: read(resolved, open) });
    const members = declarations.filter(ts.isInterfaceDeclaration).flatMap((declaration) => [...declaration.members]);
    return members.length > 0 ? ofMembers(symbol.name, members, symbol) : undefined;
  };
  /** Kept, as each alias of a chain may name the one before it twice. */
  const aliases = new Map<ts.Symbol, ts.Type>();
  const ofAlias = (symbol: ts.Symbol, { type }: ts.TypeAliasDeclaration, open: ReadonlySet<ts.Symbol>): ts.Type => {
    const known = aliases.get(symbol) ?? read(type, new Set(open).add(symbol));
    aliases.set(symbol, known);
    return known;
  };
  return (annotation) => read(annotation, new Set());
}
