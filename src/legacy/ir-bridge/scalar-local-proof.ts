// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#2782, #2790) Which locals the legacy pipeline may keep in an unboxed `f64` or `i32`.
 *
 * Its lowering coerces an `any` where a scalar is expected, so the Wasm kind of a value does not say what it is, and an
 * unboxed scalar has no tag to ask later. The checker's type of the local decides: a number, or for an `i32` a boolean,
 * which boxes by its brand (#2785). (#9382) The Prepared path never coerces a value that way and needs no such proof.
 */
import type { CodegenContext } from "../../codegen/context/types.js";
import { classifyPrimitiveProof } from "../../ir/analysis/operand-admissibility.js";
import type { AstToIrOptions } from "../../ir/from-ast.js";
import { certifiedAliasCall } from "../../ir/objects/uncurried-object-alias.js";
import { ts } from "../../ts-api.js";

/**
 * The checker for the lowering, with the proof it gives. `alwaysNumber`: (#3765) direct codegen's own proof, for a local
 * of type `any` that only ever holds numbers.
 */
export const checkerWithScalarProof = (
  checker: ts.TypeChecker,
  alwaysNumber: (declaration: ts.VariableDeclaration) => boolean = () => false,
): Pick<AstToIrOptions, "checker" | "scalarLocalProof"> => ({
  checker,
  scalarLocalProof(declaration, kind, isBound) {
    if (alwaysNumber(declaration)) return true;
    const proof = classifyPrimitiveProof(checker.getTypeAtLocation(declaration.name));
    if (proof === "number" || kind === "f64") return proof === "number";
    const { initializer } = declaration;
    return (
      proof === "boolean" ||
      // (#7106 S1g) The checker types the call of a certified alias, `__hasOwnProperty(o, n)`, as `any`.
      (initializer !== undefined &&
        ts.isCallExpression(initializer) &&
        certifiedAliasCall(initializer, isBound)?.result === "boolean")
    );
  },
});

/** {@link checkerWithScalarProof} over the whole-program number proof of `ctx`. */
export const contextWithScalarProof = ({ checker, usageInference }: CodegenContext) =>
  checkerWithScalarProof(checker, (declaration) => usageInference.scalarForDecl(declaration) === "number");
