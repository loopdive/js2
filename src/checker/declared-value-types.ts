// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10009) What the declaration of a variable, a parameter or a function writes about its value. No type is inferred. */
import { skipOuterExpressions } from "../shared/binding-writes.js";
import { ts } from "../ts-api.js";
import { ANY, FOUND_TYPES, LIBRARY_OBJECT, unionType } from "./own-types.js";

const LITERALS: ReadonlyMap<ts.SyntaxKind, ts.Type> = new Map([
  [ts.SyntaxKind.NumericLiteral, FOUND_TYPES.number],
  [ts.SyntaxKind.StringLiteral, FOUND_TYPES.string],
  [ts.SyntaxKind.NoSubstitutionTemplateLiteral, FOUND_TYPES.string],
  [ts.SyntaxKind.TemplateExpression, FOUND_TYPES.string],
  [ts.SyntaxKind.BigIntLiteral, FOUND_TYPES.bigint],
  [ts.SyntaxKind.TrueKeyword, FOUND_TYPES.boolean],
  [ts.SyntaxKind.FalseKeyword, FOUND_TYPES.boolean],
]);
const isNegative = (node: ts.Expression): node is ts.PrefixUnaryExpression =>
  ts.isPrefixUnaryExpression(node) &&
  node.operator === ts.SyntaxKind.MinusToken &&
  (ts.isNumericLiteral(node.operand) || ts.isBigIntLiteral(node.operand));

/** The type of a literal, or of a negative number. */
export const literalType = (node: ts.Expression): ts.Type | undefined =>
  LITERALS.get(isNegative(node) ? node.operand.kind : node.kind);

const isNamedFunction = (node: ts.Node): node is ts.FunctionDeclaration | ts.MethodDeclaration | ts.MethodSignature =>
  ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isMethodSignature(node);

/** `read` reads an annotation, `functionType` is that of a function, `target` follows the name of an export. */
export function declaredValueTypes(
  read: (annotation: ts.TypeNode) => ts.Type,
  functionType: (...declarations: readonly ts.SignatureDeclaration[]) => ts.Type,
  target: (name: ts.Expression) => ts.Symbol | undefined,
): (symbol: ts.Symbol) => ts.Type {
  const ofStart = (expression: ts.Expression): ts.Type => {
    const node = skipOuterExpressions(expression);
    if (ts.isFunctionExpression(node) || ts.isArrowFunction(node)) return functionType(node);
    if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) return ofTarget(node);
    return literalType(node) ?? ANY;
  };
  const ofTarget = (name: ts.Expression): ts.Type => {
    const symbol = target(name);
    return symbol ? ofSymbol(symbol) : ANY;
  };
  const ofBinding = (declaration: ts.VariableDeclaration | ts.ParameterDeclaration): ts.Type => {
    const annotation = declaration.type ?? ts.getJSDocType(declaration);
    const type = annotation ? read(annotation) : declaration.initializer ? ofStart(declaration.initializer) : ANY;
    return ts.isParameter(declaration) && declaration.questionToken ? unionType([type, FOUND_TYPES.undefined]) : type;
  };
  /** Those whose declarations are being read: one that leads to itself, as `var a = a`, says nothing. */
  const open = new Set<ts.Symbol>();
  const ofSymbol = (symbol: ts.Symbol): ts.Type => {
    if (open.has(symbol)) return ANY;
    open.add(symbol);
    try {
      return ofDeclarations(symbol);
    } finally {
      open.delete(symbol);
    }
  };
  const ofDeclarations = (symbol: ts.Symbol): ts.Type => {
    const declarations = symbol.declarations ?? [];
    const functions = declarations.filter(isNamedFunction);
    const overloads = functions.filter((fn) => !(fn as ts.FunctionLikeDeclaration).body);
    if (functions.length > 0) return functionType(...(overloads.length > 0 ? overloads : functions));
    const variable = declarations.find((each) => ts.isVariableDeclaration(each) || ts.isParameter(each));
    if (variable) return ofBinding(variable);
    const exported = declarations.find(ts.isExportAssignment);
    if (exported) return ofStart(exported.expression);
    return symbol.flags & ts.SymbolFlags.ValueModule ? LIBRARY_OBJECT : ANY;
  };
  return ofSymbol;
}
