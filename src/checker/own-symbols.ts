// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10009) What the names, members and module names in a program mean, for js2's own checker. */
import { skipOuterExpressions } from "../shared/binding-writes.js";
import { ts } from "../ts-api.js";
import { ANY_MEANING, boundNames, isVariable } from "./binder-names.js";
import { privateMember, writtenMembers } from "./written-members.js";
import { libraryMembers } from "./library-members.js";
import { moduleSymbols } from "./module-symbols.js";
import { isDeclared, newSymbol, symbolOf } from "./symbols.js";
import type { NamedFiles } from "./source-program.js";

const { SymbolFlags } = ts;
const { bindSourceFile } = ts as unknown as {
  bindSourceFile(file: ts.SourceFile, options: ts.CompilerOptions): void;
};
/** What an import stands for that leads to nothing. */
const UNKNOWN = newSymbol(SymbolFlags.Property, "unknown");

/** Whether `node` is the name of a type, or the namespace of one. */
const namesType = (node: ts.Identifier): boolean => {
  let at: ts.Node = node;
  while (ts.isQualifiedName(at.parent)) at = at.parent;
  return ts.isTypeReferenceNode(at.parent) || (ts.isExpressionWithTypeArguments(at.parent) && !isExtended(at.parent));
};
const isExtended = ({ parent }: ts.ExpressionWithTypeArguments): boolean =>
  ts.isHeritageClause(parent) && ts.isClassLike(parent.parent) && parent.token === ts.SyntaxKind.ExtendsKeyword;

/** The member `key` of the value of `receiver`, where only the program's flow can tell. */
export type FindMember = (node: ts.AccessExpression, receiver: ts.Expression, key: string) => ts.Symbol | undefined;

export function ownSymbols(program: NamedFiles, findMember: FindMember) {
  for (const file of program.getSourceFiles()) bindSourceFile(file, program.getCompilerOptions());
  const names = boundNames(program);
  const { merged, named } = names;
  const modules = moduleSymbols(program.moduleOf, (name) => named(name.text, name, ANY_MEANING));
  const library = libraryMembers(names);
  const aliased = (symbol: ts.Symbol): ts.Symbol => merged(modules.resolved(symbol) ?? UNKNOWN);

  const aliasedAt = (name: ts.Node): ts.Symbol | undefined => {
    const symbol = symbolAt(name);
    return symbol && aliased(symbol);
  };
  const writtenMember = writtenMembers(aliasedAt);
  const findMemberOf = (node: ts.AccessExpression, key: string): ts.Symbol | undefined => {
    const receiver = skipOuterExpressions(node.expression);
    const symbol = ts.isIdentifier(receiver) ? names.at(receiver) : undefined;
    const object = symbol && aliased(symbol);
    const declaration = object?.valueDeclaration;
    if (declaration && (ts.isSourceFile(declaration) || ts.isModuleDeclaration(declaration)))
      return modules.exportsOf(object).find(({ name }) => name === key);
    if (declaration && isDeclared(declaration)) {
      const type = library.interfaceOf(declaration);
      return type ? library.member(type, key) : undefined;
    }
    return writtenMember(node.expression, key) ?? findMember(node, receiver, key);
  };
  /** Each link of `a.b().c()` asks more than once what the links before it mean, so an answer is kept. */
  const members = new Map<ts.AccessExpression, ts.Symbol | undefined>();
  const memberOf = (node: ts.AccessExpression, key: string): ts.Symbol | undefined => {
    if (!members.has(node)) members.set(node, findMemberOf(node, key));
    return members.get(node);
  };
  const memberOfNamespace = ({ left, right }: ts.QualifiedName): ts.Symbol | undefined => {
    const holder = symbolAt(ts.isIdentifier(left) ? left : left.right);
    return holder && modules.exportsOf(aliased(holder)).find(({ name }) => name === right.text);
  };
  const symbolAt = (node: ts.Node): ts.Symbol | undefined => {
    if (ts.isSourceFile(node)) return ts.isExternalModule(node) ? symbolOf(node) : undefined;
    if (ts.isPrivateIdentifier(node)) return privateMember(node);
    if (ts.isPropertyAccessExpression(node))
      return ts.isPrivateIdentifier(node.name) ? privateMember(node.name) : memberOf(node, node.name.text);
    if (ts.isQualifiedName(node)) return memberOfNamespace(node);
    if (ts.isStringLiteralLike(node))
      return ts.isElementAccessExpression(node.parent) && node.parent.argumentExpression === node
        ? memberOf(node.parent, node.text)
        : modules.module(node);
    if (!ts.isIdentifier(node)) return undefined;
    const { parent } = node;
    if ((ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent)) && parent.propertyName === node)
      return modules.specified(parent);
    if (ts.isQualifiedName(parent) && parent.right === node) return memberOfNamespace(parent);
    if (namesType(node))
      return named(node.text, node, ts.isQualifiedName(parent) ? SymbolFlags.Namespace : SymbolFlags.Type);
    if (isVariable(node)) return names.at(node);
    return ts.isPropertyAccessExpression(parent) ? memberOf(parent, node.text) : undefined;
  };
  /** The function that `call` calls by its name, also an imported one. */
  const calleeOf = (call: ts.Node): ts.Declaration | undefined => {
    if (!ts.isCallExpression(call)) return undefined;
    const callee = skipOuterExpressions(call.expression);
    if (ts.isFunctionExpression(callee) || ts.isArrowFunction(callee)) return callee;
    return aliasedAt(callee)?.valueDeclaration;
  };
  return { names, modules, library, aliased, aliasedAt, symbolAt, calleeOf };
}
