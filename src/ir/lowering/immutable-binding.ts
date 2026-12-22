// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8466) The write to an immutable binding: a `const`, a class's name inside its body, a function expression's own name. */
import { checkerOracleOf } from "../../checker/oracle.js";
import { ts } from "../../ts-api.js";
import { immutableBindingOf } from "../bindings/const-binding-writes.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrValueId } from "../nodes.js";
import { demoteToLegacy } from "../outcomes.js";
import { emitThrowTypeErrorAlways, type TypeErrorMaker } from "../realm/throw-type-error.js";
import type { CarrierReference } from "./object-environment.js";

/** What an immutable binding's reference lowers through; `read` is the ordinary read, as a dynamic value. */
interface ImmutableReferenceHost {
  readonly builder: IrFunctionBuilder;
  readonly functionCodeStrict?: boolean;
  readonly typeError: TypeErrorMaker;
  read(id: ts.Identifier): IrValueId;
}

/**
 * (#8466) The reference of a write target whose binding is immutable, or `undefined` for a mutable one. Its write is
 * SetMutableBinding (§9.1.1.1.5): a ReferenceError before the initialization, by the binding's read, then a TypeError.
 * A function expression's own name is always initialized, and a sloppy write to it does nothing.
 */
export function immutableReference(id: ts.Identifier, host: ImmutableReferenceHost): CarrierReference | undefined {
  const binding = immutableBindingOf(id);
  if (binding === undefined) return undefined;
  const ownName = binding === "function name";
  return {
    read: () => host.read(id),
    write: () => {
      if (!ownName) host.read(id);
      if (!ownName || host.functionCodeStrict !== false)
        emitThrowTypeErrorAlways(host.builder, "Assignment to constant variable.", host.typeError);
    },
  };
}

/**
 * Refuses `id += …` where the binding holds a function or a class: the addition reads its source text
 * (§20.2.3.5 Function.prototype.toString), which no closure carries, and would trap without a name.
 */
export function refuseFunctionTextAddition(
  id: ts.Identifier,
  operator: ts.SyntaxKind,
  cx: { readonly checker?: ts.TypeChecker; readonly funcName: string },
): void {
  if (operator !== ts.SyntaxKind.PlusEqualsToken || !cx.checker) return;
  // The checker gives the written name itself no type.
  const oracle = checkerOracleOf(cx.checker);
  const declaration = oracle.valueDeclarationOf(id);
  if (declaration && (ts.isClassLike(declaration) || oracle.typeFactOf(declaration).kind === "function"))
    demoteToLegacy(
      "compound-assign-unsupported",
      `ir/from-ast: += on the function "${id.text}" reads its source text (${cx.funcName})`,
    );
}
