// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7687) Which function-level locals from-ast widens to the dynamic carrier on the native dynamic lane, for the
 * provenance (`source-dynamic-provenance.ts`).
 *
 * from-ast types a local from the value it is created with (or its syntactic annotation, never a JSDoc tag:
 * `syntacticAnnotation`) unless the resolver hook `localNeedsDynamicCarrier` widens it: a hoisted `var` (read before
 * it is written), a local stored into again whose first value has no typed slot on the lane, a local created with a
 * value of one type and later stored one that is known to be, or on some path is, of another (`var n = 0; n = "s"`,
 * `n = c ? "s" : 1`), and a local a later store of which from-ast lowers as the dynamic value (provenance's
 * `lowers-dynamic` question). (#8049) That covers `=` and `+=` of a member or element read (`sum += arr[i]`: `+`
 * concatenates, so the local must hold the value itself, never its ToNumber), and (#8817) of what only the program shows:
 * a top-level binding in its dynamic home, a function's dynamic result, `this` and its members, a member of an instance, a
 * built-in's result, also through a variable that holds the built-in, and a local of several types (`c ? "a" : 1`, `s || 1`)
 * that the checker narrows. A ToNumeric compound (`-=`, `++`) stores a number and never widens a number.
 *
 * Still refused by name, as a store into a number local:
 * - a method's result on a receiver with a syntactic annotation (`n = s.charCodeAt(0)`, `s: string`), which some lowerings
 *   answer typed;
 * - a local annotated with anything but a primitive type (`let u: string | number = c ? "a" : 1`, `let u: any = …`), once
 *   the checker narrows it to a number: this module answers for unannotated locals only;
 * - an imported function's result that is a number (`callCarries` takes it for dynamic, the flow rule refuses it);
 * - a widened local that is then returned as an annotated `number`.
 * A value from-ast has no lowering for (`var p = parseInt`, `super.x`, a tagged template) is refused wherever it stands.
 *
 * The locals whose stores pass values among themselves are answered together (`solved`): a typed copy cycle
 * (`t = a + b; a = b; b = t`) stays typed, and one dynamic value anywhere in it widens all of it.
 */
import { ts } from "../../ts-api.js";
import type { IdentifierWrite } from "../../shared/binding-writes.js";
import type { FixpointQuestions } from "../analysis/least-fixpoint.js";
import { isInWithBody } from "../../shared/var-declaration-lists.js";
import { preparedOtherWrites } from "../modules/module-binding-script-var.js";
import { syntacticAnnotation } from "../functions/effective-type-annotations.js";
import { isHoistedVar } from "../functions/function-hoisting.js";

export interface SourceDynamicLocals {
  /** The local's value may be the dynamic value. */
  readonly carries: (declaration: ts.VariableDeclaration) => boolean;
  /** from-ast widens the local, which then carries. */
  readonly widened: (declaration: ts.VariableDeclaration) => boolean;
}

/**
 * The locals of a program. `initialCarries` answers an initializer, `storeCarries` and `storeRetypes` a store. `solved`
 * is the program's fixpoint: a store may ask the plan of a member read, which rests on what the object's literal stores.
 */
export function sourceDynamicLocals(
  checker: ts.TypeChecker,
  dynamicCarrier: boolean,
  solved: FixpointQuestions,
  initialCarries: (initializer: ts.Expression) => boolean,
  storeCarries: (write: IdentifierWrite) => boolean,
  storeRetypes: (initializer: ts.Expression, write: IdentifierWrite) => boolean,
): SourceDynamicLocals {
  // The stores other than the declaration's own. A `const` has none that land (each throws).
  const laterStores = (declaration: ts.VariableDeclaration): readonly IdentifierWrite[] | undefined =>
    ts.isIdentifier(declaration.name) && (declaration.parent.flags & ts.NodeFlags.Const) === 0
      ? preparedOtherWrites(checker, declaration.name)
      : [];
  const widens = solved((declaration: ts.VariableDeclaration): boolean => {
    const stores = laterStores(declaration);
    const { initializer } = declaration;
    return (
      dynamicCarrier &&
      (isHoistedVar(declaration, checker) ||
        // Created with a value the lane has no typed slot for, and stored into again (or its stores are unknown).
        (stores?.length !== 0 && slotlessInitializer(checker, declaration)) ||
        // (#8135) A declaration in a `with` body initializes through the object environment, on the carrier.
        isInWithBody(declaration) ||
        // Created with a value of one known type, and a store may be of another.
        (initializer !== undefined && stores?.some((write) => storeRetypes(initializer, write)) === true) ||
        (stores ?? []).some(storeCarries))
    );
  });
  const mayCarry = solved((declaration: ts.VariableDeclaration): boolean => {
    const { initializer } = declaration;
    // Without an initializer a local starts as `undefined`; a for-in or for-of head is bound by its loop.
    return widens(declaration) || (initializer === undefined ? !isLoopHead(declaration) : initialCarries(initializer));
  });
  const unannotated = (declaration: ts.VariableDeclaration): boolean => syntacticAnnotation(declaration) === undefined;
  return {
    carries: (declaration) => unannotated(declaration) && mayCarry(declaration),
    widened: (declaration) => unannotated(declaration) && widens(declaration),
  };
}

function isLoopHead(declaration: ts.VariableDeclaration): boolean {
  const loop = declaration.parent.parent;
  return ts.isForInStatement(loop) || ts.isForOfStatement(loop);
}

/**
 * (#7354 L0b) The initializer's value is one the lane has no typed slot for: a string (its representation is the
 * program's own type) and (#7687) `undefined` or `null` (`void 0`, a call of a function without a result). A local
 * created with it and stored into again lives in the carrier.
 */
function slotlessInitializer(checker: ts.TypeChecker, declaration: ts.VariableDeclaration): boolean {
  const { initializer } = declaration;
  return (
    initializer !== undefined &&
    (checker.getTypeAtLocation(initializer).flags &
      (ts.TypeFlags.StringLike | ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Void)) !==
      0
  );
}
