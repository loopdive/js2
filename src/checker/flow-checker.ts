// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9554) A program's checker without TypeScript's inference for JavaScript files. The binder's tables say which
 * declaration a name means (`binder-names.ts`), TypeScript what an annotation says and what the library declares. What a
 * value of a JavaScript file is, js2's own flow says; where it finds no single type, the value is `any`. The call of a
 * built-in's method keeps TypeScript's signature.
 */
import type { FoundType, FoundTypes } from "../shared/found-types.js";
import { isInJavaScriptFile } from "../shared/js-source-file.js";
import { isPlainAssignmentTarget, skipOuterExpressions } from "../shared/binding-writes.js";
import { aliasedSymbol } from "../shared/aliased-symbol.js";
import { knownClosureOf } from "../shared/known-closures.js";
import { ts } from "../ts-api.js";
import { boundNames } from "./binder-names.js";
import { programTypeChecker } from "./program-type-checker.js";
import type { SourceProgram } from "./source-program.js";

/** The flow over a file of the program with this `entry`. It runs at the first question about the file. */
export type FindTypes = (source: ts.SourceFile, checker: ts.TypeChecker, entry: ts.SourceFile) => FoundTypes;

/** The checker of the `program` with this `entry`; TypeScript's own where nothing finds types. */
export function flowChecker(program: SourceProgram, entry: ts.SourceFile, findTypes?: FindTypes): ts.TypeChecker {
  if (!findTypes) return programTypeChecker(program);
  const checker = boundNames(program);
  const any = checker.getAnyType();
  const typeOf: Readonly<Record<FoundType, ts.Type>> = {
    number: checker.getNumberType(),
    string: checker.getStringType(),
    boolean: checker.getBooleanType(),
    bigint: checker.getBigIntType(),
    undefined: checker.getUndefinedType(),
    null: checker.getNullType(),
    function: checker.getDeclaredTypeOfSymbol(
      checker.resolveName("Function", undefined, ts.SymbolFlags.Interface, false)!,
    ),
    object: checker.getNonPrimitiveType(),
  };
  const found = new Map<ts.SourceFile, FoundTypes>();
  const inFile = (node: ts.Node): FoundTypes => {
    const source = node.getSourceFile();
    let types = found.get(source);
    if (!types) found.set(source, (types = findTypes(source, checker, entry)));
    return types;
  };
  const typed = (type: FoundType | undefined): ts.Type => (type ? typeOf[type] : any);

  // Of a type the compiler declared (`proven-types.ts`) the checker knows the declaration, not the node: that has no text.
  const ofBinding = (declaration: ts.VariableDeclaration | ts.ParameterDeclaration): ts.Type => {
    if (declaration.type) return checker.getTypeAtLocation(declaration);
    if (ts.isIdentifier(declaration.name)) return typed(inFile(declaration).ofDeclaration(declaration));
    // A pattern has the type of what it takes apart.
    return ts.isVariableDeclaration(declaration) && declaration.initializer
      ? ofExpression(declaration.initializer)
      : any;
  };
  const resultOf = (fn: ts.SignatureDeclaration): ts.Type => {
    if (fn.type) return checker.getReturnTypeOfSignature(checker.getSignatureFromDeclaration(fn)!);
    const type = inFile(fn).ofResult(fn);
    return type === "undefined" ? checker.getVoidType() : typed(type); // (#9788) An export without a result is a function.
  };
  /** The function that `call` calls by its name, also an imported one. */
  const calleeOf = (call: ts.Expression | ts.CallLikeExpression): ts.Declaration | undefined =>
    ts.isCallExpression(call) ? declarationOf(skipOuterExpressions(call.expression)) : undefined;
  const declarationOf = (name: ts.Expression): ts.Declaration | undefined => {
    const symbol = ts.isIdentifier(name) ? checker.getSymbolAtLocation(name) : undefined;
    return symbol && aliasedSymbol(checker, symbol)?.valueDeclaration;
  };
  const ofExpression = (node: ts.Expression): ts.Type => {
    // (#10147) The left side of `a = v` has no value. As in TypeScript, its type says what the variable takes.
    const target = isPlainAssignmentTarget(node) ? declarationOf(node) : undefined;
    if (target && isBinding(target) && isInJavaScriptFile(target)) return ofBinding(target);
    // Whatever the function answers, a call hands it over in the form that all of its calls share.
    const form = knownClosureOf(node);
    if (form) return form.result === "number" ? typeOf.number : any;
    const callee = calleeOf(node);
    // The flow may see one file only.
    if (callee && ts.isFunctionDeclaration(callee) && (callee.type || callee.getSourceFile() !== node.getSourceFile()))
      return isInJavaScriptFile(callee) ? resultOf(callee) : checker.getTypeAtLocation(node);
    return typed(inFile(node).ofValue(node));
  };
  return {
    ...checker,
    getTypeAtLocation(node) {
      if (!isInJavaScriptFile(node) || ts.isTypeNode(node)) return checker.getTypeAtLocation(node);
      if (isBinding(node)) return ofBinding(node);
      if (isBinding(node.parent) && node.parent.name === node) return ofBinding(node.parent);
      return ts.isExpression(node) ? ofExpression(node) : any;
    },
    getTypeOfSymbol: (symbol) => (isInJavaScriptFile(symbol.valueDeclaration) ? any : checker.getTypeOfSymbol(symbol)),
    getTypeOfSymbolAtLocation: (symbol, node) =>
      isInJavaScriptFile(symbol.valueDeclaration) ? any : checker.getTypeOfSymbolAtLocation(symbol, node),
    getContextualType: (node) => (isInJavaScriptFile(node) ? undefined : checker.getContextualType(node)),
    getReturnTypeOfSignature: (signature) =>
      isInJavaScriptFile(signature.declaration)
        ? resultOf(signature.declaration as ts.SignatureDeclaration)
        : checker.getReturnTypeOfSignature(signature),
    getResolvedSignature(call, ...rest) {
      const callee = isInJavaScriptFile(call) ? calleeOf(call) : undefined;
      if (!isInJavaScriptFile(callee)) return checker.getResolvedSignature(call, ...rest);
      const fn = ts.isVariableDeclaration(callee) ? callee.initializer : callee;
      return fn && ts.isFunctionLike(fn) ? checker.getSignatureFromDeclaration(fn) : undefined;
    },
  };
}

const isBinding = (node: ts.Node): node is ts.VariableDeclaration | ts.ParameterDeclaration =>
  ts.isVariableDeclaration(node) || ts.isParameter(node);
