// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10104) `missingNumbers` asked before the program has its types: from the names alone, and with every element one that
 * may be missing.
 */
import { ts } from "../../ts-api.js";
import { type MissingNumberProgram, type MissingNumbers, missingNumbers } from "../dynamic/missing-numbers.js";
import { type InitializedLocal, isInitializedLexical } from "../dynamic/proven-numbers.js";
import { enclosingFunctionBody } from "./function-declaration-values.js";

export interface UntypedNumberProgram extends Pick<
  MissingNumberProgram,
  "solved" | "otherWrites" | "calls" | "mayReadNonFinite"
> {
  readonly declarationOf: (name: ts.Identifier) => ts.Declaration | undefined;
}

export function untypedMissingNumbers({ declarationOf, ...program }: UntypedNumberProgram): MissingNumbers {
  const valueDeclarationOf = (node: ts.Node) => (ts.isIdentifier(node) ? declarationOf(node) : undefined);
  const oracle: MissingNumberProgram["oracle"] = {
    valueDeclarationOf,
    aliasedValueDeclarationOf: valueDeclarationOf,
    variableDeclarationOf: (node) => {
      const declaration = valueDeclarationOf(node);
      return declaration && ts.isVariableDeclaration(declaration) ? declaration : undefined;
    },
  };
  return missingNumbers({
    ...program,
    oracle,
    ranges: { oracle },
    isInitializedLocal: (variable): variable is InitializedLocal =>
      isInitializedLexical(variable) && enclosingFunctionBody(variable) !== undefined,
    findsElement: () => false,
  });
}
