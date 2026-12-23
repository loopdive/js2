// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8466) The write to an immutable binding: a `const`, an import, a class's name inside its body, a function
 * expression's own name, (#8660) a constant of the global object.
 */
import type { TypeOracle } from "../../checker/oracle.js";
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
 * An import and a function expression's own name are always initialized (whatever the state of the binding an import
 * names, §9.1.1.5.5), and a sloppy write to the latter does nothing. (#8660) So is a constant of the global object,
 * whose write is that object's failing [[Set]] (§6.2.5.6 step 3.c), which sloppy code ignores as well.
 */
export function immutableReference(id: ts.Identifier, host: ImmutableReferenceHost): CarrierReference | undefined {
  const binding = immutableBindingOf(id);
  if (binding === undefined) return undefined;
  const sloppyIgnores = binding === "function name" || binding === "global constant";
  const message =
    binding === "global constant"
      ? `Cannot assign to read only property '${id.text}' of object '#<Object>'`
      : "Assignment to constant variable.";
  return {
    read: () => host.read(id),
    write: () => {
      if (binding === "const") host.read(id);
      if (!sloppyIgnores || host.functionCodeStrict !== false)
        emitThrowTypeErrorAlways(host.builder, message, host.typeError);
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
  oracle: TypeOracle | undefined,
  funcName: string,
): void {
  if (operator !== ts.SyntaxKind.PlusEqualsToken || !oracle) return;
  // The checker gives the written name itself no type.
  const declaration = oracle.valueDeclarationOf(id);
  if (declaration && (ts.isClassLike(declaration) || oracle.typeFactOf(declaration).kind === "function"))
    demoteToLegacy(
      "compound-assign-unsupported",
      `ir/from-ast: += on the function "${id.text}" reads its source text (${funcName})`,
    );
}
