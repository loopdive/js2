// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8839) A type checker that knows only what the compiler finds out itself: every type it is asked for comes from the
// in-house analysis (`src/checker/inhouse-oracle.ts`), and is `any` where that has no answer. Symbols and signatures,
// which say what a name refers to, stay TypeScript's.
import type ts from "typescript";
import { InHouseOracle } from "../../../src/checker/inhouse-oracle.ts";
import type { TypeFact } from "../../../src/checker/oracle.ts";
import { ts as api } from "../../../src/ts-api.ts";

export function withoutTypeScriptTypes(checker: ts.TypeChecker): ts.TypeChecker {
  const oracle = new InHouseOracle();
  const typeOf = (fact: TypeFact): ts.Type => {
    switch (fact.kind) {
      case "number":
        return checker.getNumberType();
      case "string":
        return checker.getStringType();
      case "boolean":
        return checker.getBooleanType();
      case "bigint":
        return checker.getBigIntType();
      case "undefined":
        return checker.getUndefinedType();
      case "null":
        return checker.getNullType();
      case "void":
        return checker.getVoidType();
      default:
        return checker.getAnyType();
    }
  };
  // The analysis answers for a declaration, not for its name.
  const typeAt = (node: ts.Node): ts.Type => {
    const { parent } = node;
    const isName = parent && (api.isVariableDeclaration(parent) || api.isParameter(parent)) && parent.name === node;
    return typeOf(oracle.typeFactOf(isName ? parent : node));
  };
  const typeOfSymbol = (symbol: ts.Symbol): ts.Type =>
    symbol.valueDeclaration ? typeAt(symbol.valueDeclaration) : checker.getAnyType();
  const replaced: Partial<ts.TypeChecker> = {
    getTypeAtLocation: typeAt,
    getTypeOfSymbolAtLocation: typeOfSymbol,
    getTypeOfSymbol: typeOfSymbol,
    getContextualType: () => undefined,
    getReturnTypeOfSignature: ({ declaration }) => {
      const result = declaration && oracle.signatureOf(declaration)?.returns;
      return result ? typeOf(result) : checker.getAnyType();
    },
  };
  return Object.assign(Object.create(checker) as ts.TypeChecker, replaced);
}
