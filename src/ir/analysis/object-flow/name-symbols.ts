// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type ts from "typescript";
import { blockFunctionNamed } from "../../../shared/annexb-block-functions.js";
import { identifierValueSymbol } from "../../../shared/binding-writes.js";

/**
 * What an identifier reads or stores in. The checker takes every file for strict code, where the function of a block
 * stays in the block: from outside, it finds no declaration of the name, or another one further out.
 */
export function symbolNamed(checker: ts.TypeChecker, name: ts.Identifier): ts.Symbol | undefined {
  const symbol = identifierValueSymbol(checker, name);
  const fn = blockFunctionNamed(name, symbol?.declarations?.[0]);
  return fn ? checker.getSymbolAtLocation(fn.name) : symbol;
}
