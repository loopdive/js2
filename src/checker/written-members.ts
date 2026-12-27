// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10009) The member that an access means, where the source writes what its receiver is: by a type, or by `new C()`. */
import { isStaticElement } from "../shared/class-syntax.js";
import { ts } from "../ts-api.js";
import { symbolOf } from "./symbols.js";

/** A class of the program with the members of the class itself, or of its instances. */
interface Owner {
  readonly symbol: ts.Symbol;
  readonly table: "exports" | "members";
}
type Written = Owner | ts.TypeNode;
type SymbolAt = (name: ts.Node) => ts.Symbol | undefined;
type Declared = Partial<Pick<ts.VariableDeclaration, "type" | "initializer">>;

const { SymbolFlags, SyntaxKind } = ts;
const isOwner = (written: Written): written is Owner => "table" in written;
/** An annotation that leaves open what the value is. */
const isOpen = ({ kind }: ts.TypeNode): boolean => kind === SyntaxKind.AnyKeyword || kind === SyntaxKind.UnknownKeyword;
const isMissing = (node: ts.TypeNode): boolean =>
  node.kind === SyntaxKind.UndefinedKeyword ||
  (ts.isLiteralTypeNode(node) && node.literal.kind === SyntaxKind.NullKeyword);

/** Finds the member that the written type or class of a receiver has. `symbolAt` says what a name means. */
export function writtenMembers(symbolAt: SymbolAt): (receiver: ts.Expression, key: string) => ts.Symbol | undefined {
  /** The declarations being read: one that leads to itself says nothing. */
  const open = new Set<ts.Node>();
  const ofDeclaration = (declaration: ts.Node | undefined): Written | undefined => {
    if (!declaration || open.has(declaration)) return undefined;
    open.add(declaration);
    try {
      if (ts.isBindingElement(declaration)) return ofElement(declaration);
      const { type, initializer } = declaration as Declared;
      if (type) return ofType(type);
      if (initializer) return ofExpression(initializer);
      const loop = declaration.parent?.parent;
      return loop && ts.isForOfStatement(loop) ? elementOf(ofExpression(loop.expression)) : undefined;
    } finally {
      open.delete(declaration);
    }
  };

  /** Of a name in a pattern. Its default counts where nothing says what the pattern takes apart. */
  const ofElement = ({ parent, propertyName, name, initializer }: ts.BindingElement): Written | undefined => {
    const holder = parent.parent;
    if (!ts.isBindingElement(holder) && !holder.type && !holder.initializer)
      return initializer && ofExpression(initializer);
    const whole = ofDeclaration(holder);
    if (!whole) return undefined;
    if (ts.isArrayBindingPattern(parent)) return elementOf(whole);
    const key = propertyName ?? name;
    return ts.isIdentifier(key) ? ofDeclaration(memberOf(whole, key.text)?.valueDeclaration) : undefined;
  };

  const ofExpression = (node: ts.Expression): Written | undefined => {
    if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) return ofType(node.type);
    if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node))
      return ofExpression(node.expression);
    if (node.kind === SyntaxKind.ThisKeyword) return ownerOfThis(node);
    if (ts.isNewExpression(node)) return instanceOf(symbolAt(node.expression));
    if (ts.isElementAccessExpression(node)) {
      const { argumentExpression: key } = node;
      return ts.isStringLiteralLike(key) ? ofExpression(key) : elementOf(ofExpression(node.expression));
    }
    if (ts.isCallExpression(node)) return ofResult(symbolAt(node.expression)?.valueDeclaration);
    const symbol =
      ts.isIdentifier(node) || ts.isPropertyAccessExpression(node) || ts.isStringLiteralLike(node)
        ? symbolAt(node)
        : undefined;
    if (symbol && symbol.flags & SymbolFlags.Class) return { symbol, table: "exports" };
    return ofDeclaration(symbol?.valueDeclaration);
  };
  const ofResult = (callee: ts.Declaration | undefined): Written | undefined => {
    const fn = callee && ts.isVariableDeclaration(callee) ? callee.initializer : callee;
    return fn && ts.isFunctionLike(fn) && fn.type ? ofType(fn.type) : undefined;
  };

  /** What the annotation names behind aliases, constraints and what may be missing. */
  const ofType = (node: ts.TypeNode): Written | undefined => {
    if (isOpen(node) || open.has(node)) return undefined;
    if (ts.isParenthesizedTypeNode(node)) return ofType(node.type);
    if (ts.isUnionTypeNode(node)) {
      const [only, ...others] = node.types.filter((part) => !isMissing(part));
      return only && others.length === 0 ? ofType(only) : undefined;
    }
    const symbol = ts.isTypeReferenceNode(node) ? symbolAt(node.typeName) : undefined;
    const meant = symbol?.declarations?.find(
      (each) => ts.isTypeAliasDeclaration(each) || ts.isTypeParameterDeclaration(each),
    );
    if (!meant) return instanceOf(symbol) ?? node;
    const named = ts.isTypeAliasDeclaration(meant) ? meant.type : (meant as ts.TypeParameterDeclaration).constraint;
    open.add(node);
    try {
      return named && ofType(named);
    } finally {
      open.delete(node);
    }
  };
  const elementOf = (list: Written | undefined): Written | undefined => {
    if (!list || isOwner(list)) return undefined;
    if (ts.isTypeOperatorNode(list)) return elementOf(list.type);
    if (ts.isArrayTypeNode(list)) return ofType(list.elementType);
    const isArray = ts.isTypeReferenceNode(list) && /^(?:Readonly)?Array$/.test(list.typeName.getText());
    const [element] = (isArray && list.typeArguments) || [];
    return element && ofType(element);
  };

  const inClass = ({ symbol, table }: Owner, key: string): ts.Symbol | undefined => {
    const passed = new Set<ts.Symbol>();
    for (let at: ts.Symbol | undefined = symbol; at && !passed.has(at); at = parentOf(at, symbolAt)) {
      const member = at[table]?.get(ts.escapeLeadingUnderscores(key));
      if (member) return member;
      passed.add(at);
    }
    return undefined;
  };
  const inType = (type: ts.TypeNode, key: string): ts.Symbol | undefined => {
    if (ts.isIntersectionTypeNode(type))
      return firstOf(type.types, (part) => {
        const written = ofType(part);
        return written && memberOf(written, key);
      });
    const holder = ts.isTypeReferenceNode(type) ? symbolAt(type.typeName) : symbolOf(type);
    return holder && inInterface(holder, key, new Set());
  };
  const inInterface = (holder: ts.Symbol, key: string, passed: Set<ts.Symbol>): ts.Symbol | undefined => {
    if (passed.has(holder)) return undefined;
    passed.add(holder);
    const parents = holder.declarations?.filter(ts.isInterfaceDeclaration).flatMap(extendedBy) ?? [];
    return (
      holder.members?.get(ts.escapeLeadingUnderscores(key)) ??
      firstOf(parents, (name) => {
        const parent = symbolAt(name);
        const owner = instanceOf(parent);
        return owner ? inClass(owner, key) : parent && inInterface(parent, key, passed);
      })
    );
  };
  const memberOf = (written: Written, key: string): ts.Symbol | undefined =>
    isOwner(written) ? inClass(written, key) : inType(written, key);
  return (receiver, key) => {
    const written = ofExpression(receiver);
    return written && memberOf(written, key);
  };
}

/** What `find` finds for the first of `items` that has it. */
function firstOf<Item, Found>(items: readonly Item[], find: (item: Item) => Found | undefined): Found | undefined {
  for (const item of items) {
    const found = find(item);
    if (found !== undefined) return found;
  }
  return undefined;
}

const extendedBy = ({ heritageClauses = [] as never }: ts.InterfaceDeclaration): readonly ts.Expression[] =>
  heritageClauses.flatMap(({ types }) => types.map(({ expression }) => expression));

const instanceOf = (symbol: ts.Symbol | undefined): Owner | undefined =>
  symbol && symbol.flags & SymbolFlags.Class ? { symbol, table: "members" } : undefined;

/** The private member that `name` means: the innermost class around it that declares one of this name has it. */
export function privateMember(name: ts.PrivateIdentifier): ts.Symbol | undefined {
  for (let at: ts.Node | undefined = name; at; at = at.parent) {
    const members: readonly ts.ClassElement[] = ts.isClassLike(at) ? at.members : [];
    const member = members.find(
      (each) => each.name && ts.isPrivateIdentifier(each.name) && each.name.text === name.text,
    );
    if (member) return symbolOf(member);
  }
  return undefined;
}

/** The class whose member the `this` stands in, not behind a function with a `this` of its own. */
function ownerOfThis(node: ts.Node): Owner | undefined {
  const hasThis = (at: ts.Node) => ts.isClassElement(at) || (ts.isFunctionLike(at) && !ts.isArrowFunction(at));
  const member = ts.findAncestor(node, hasThis);
  if (!member || !ts.isClassElement(member) || !ts.isClassLike(member.parent)) return undefined;
  const symbol = symbolOf(member.parent);
  return symbol && { symbol, table: isStaticElement(member) ? "exports" : "members" };
}

function parentOf({ valueDeclaration }: ts.Symbol, symbolAt: SymbolAt): ts.Symbol | undefined {
  const heritage = valueDeclaration && ts.isClassLike(valueDeclaration) ? valueDeclaration.heritageClauses : undefined;
  const parent = heritage?.find(({ token }) => token === SyntaxKind.ExtendsKeyword)?.types[0]?.expression;
  return parent && ts.isIdentifier(parent) ? symbolAt(parent) : undefined;
}
