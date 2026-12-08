// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7926) Parameter defaults of a dynamic function on the Prepared path (§10.2.11 step 26): which lists the entry
// lowering takes, and the conditional that takes a default. from-ast owns the initializer's lowering and the scope.
import { ts } from "../ts-api.js";
import { isNonReferenceName } from "../shared/binding-writes.js";
import { collectPatternBindingNames } from "./analysis/ast-scope.js";
import type { IrFunctionBuilder } from "./builder.js";
import { JS_TAG_IDS } from "./js-tag-domain.js";
import type { IrClosureSignature, IrType, IrValueId } from "./nodes.js";
import { demoteToLegacy } from "./outcomes.js";

/** A parameter with a default: its raw argument, and the binding the body reads once the default is taken. */
export interface PendingParameterDefault {
  readonly parameter: ts.ParameterDeclaration;
  readonly name: string;
  readonly rawValue: IrValueId;
  readonly type: IrType;
  readonly initializer: ts.Expression;
}

/**
 * The defaults the entry lowering does not model: a binding pattern's (its destructuring ignores the default), and,
 * because §10.2.11 step 26 binds the formals left to right, one that names its own or a later parameter, which reads
 * it before its initialization (a ReferenceError the entry does not raise). Such a list is refused.
 */
export function refuseUnmodelledParameterDefaults(
  parameters: readonly ts.ParameterDeclaration[],
  funcName: string,
): void {
  parameters.forEach((parameter, index) => {
    if (!parameter.initializer) return;
    if (!ts.isIdentifier(parameter.name))
      demoteToLegacy("param-shape-rejected", `ir/from-ast: a binding pattern parameter has a default (${funcName})`);
    const uninitialized = new Set(
      parameters.slice(index).flatMap((later) => [...collectPatternBindingNames(later.name)]),
    );
    const readsUninitialized = (node: ts.Node): boolean =>
      ts.isIdentifier(node)
        ? uninitialized.has(node.text) && !isNonReferenceName(node)
        : (ts.forEachChild(node, (child) => readsUninitialized(child) || undefined) ?? false);
    if (readsUninitialized(parameter.initializer))
      demoteToLegacy("param-shape-rejected", `ir/from-ast: a default reads a parameter in its TDZ (${funcName})`);
  });
}

/** The parameter's value: its initializer, lowered by `lowerInitializer` in the body's entry, exactly when the argument is undefined. */
export function lowerDynamicParameterDefault(
  pending: PendingParameterDefault,
  builder: IrFunctionBuilder,
  lowerInitializer: (initializer: ts.Expression) => IrValueId,
): IrValueId {
  const missing = builder.emitTagTest(pending.rawValue, JS_TAG_IDS.Undefined);
  return builder.emitIfElseValue(
    missing,
    () => lowerInitializer(pending.initializer),
    () => pending.rawValue,
    pending.type,
  );
}

/**
 * The all-dynamic contract: its defaults are any expression, evaluated in the body's entry, so only a typed
 * signature's numeric default suffix is re-derived from the source.
 */
export function isDynamicClosureSignature(signature: IrClosureSignature): boolean {
  return signature.returnType?.kind === "dynamic" && signature.params.every((param) => param.kind === "dynamic");
}
