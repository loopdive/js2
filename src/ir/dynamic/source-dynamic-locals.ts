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
 * `in-function` question). (#8049) That covers `=` and `+=` of a member or element read (`sum += arr[i]`: `+`
 * concatenates, so the local must hold the value itself, never its ToNumber); a ToNumeric compound (`-=`, `++`) stores
 * a number and never widens a number. Still refused by name, by from-ast: a read the checker narrows to the local's own
 * type of a local created with a value of several types (`let u = c ? "a" : 1; if (typeof u === "number") n = u`).
 *
 * The locals whose stores pass values among themselves are answered together (`solved`): a typed copy cycle
 * (`t = a + b; a = b; b = t`) stays typed, and one dynamic value anywhere in it widens all of it.
 *
 * (#9534) A name in a pattern is a local like any other. It is created with the value its pattern takes out of a
 * literal (`let [a, b] = [1, 2]`); what it takes out of anything else counts as the dynamic value.
 *
 * (#10144) A local without an initializer starts as `undefined`, the dynamic value, unless no read finds that and each
 * store is a number: `var i; for (i = 0; …)` is then a local of numbers, as with `var i = 0`.
 */
import { ts } from "../../ts-api.js";
import type { JsTag } from "../../checker/oracle.js";
import type { IdentifierWrite } from "../../shared/binding-writes.js";
import type { JsValueType } from "../analysis/ir-operand-family.js";
import type { FixpointQuestions } from "../analysis/least-fixpoint.js";
import { isStoredBeforeRead } from "../analysis/object-flow/first-store.js";
import { localOf } from "../analysis/object-flow/locals.js";
import { isConstantDeclarationList, isInWithBody } from "../../shared/var-declaration-lists.js";
import { type BindingLeaf, bindingDeclarationList } from "../bindings/binding-pattern-plan.js";
import { literalLeafSource } from "../bindings/literal-pattern-plan.js";
import { preparedOtherWrites } from "../modules/module-binding-script-var.js";
import { syntacticAnnotation } from "../functions/effective-type-annotations.js";
import { isEntryLexical } from "../functions/entry-lexicals.js";
import { isHoistedVar } from "../functions/function-hoisting.js";
import { remembered } from "./remembered-answers.js";

/** A local's declaration, or its name in the pattern of one. */
export type LocalDeclaration = ts.VariableDeclaration | BindingLeaf;

export interface SourceDynamicLocals {
  /** The local's value may be the dynamic value. */
  readonly carries: (declaration: LocalDeclaration) => boolean;
  /** from-ast widens the local, which then carries. */
  readonly widened: (declaration: LocalDeclaration) => boolean;
  /** (#10144) The local has no initializer, and all that a read finds in it are numbers. */
  readonly holdsLateNumbers: (declaration: LocalDeclaration) => boolean;
  /** (#9382) A store may not fit the slot of `first`, the type the initializer turned out to have. */
  readonly storesOther: (declaration: LocalDeclaration, first: JsValueType) => boolean;
}

/**
 * The expression `declaration` is created with. Without one, a declaration starts as `undefined`, and a name in a
 * pattern with whatever the pattern reads.
 */
export function createdWith(declaration: LocalDeclaration): ts.Expression | undefined {
  if (ts.isVariableDeclaration(declaration)) return declaration.initializer;
  const source = literalLeafSource(declaration);
  return typeof source === "object" ? source : undefined;
}

export const isUnannotated = (declaration: LocalDeclaration): boolean =>
  ts.isBindingElement(declaration) || syntacticAnnotation(declaration) === undefined;

/**
 * The locals of a program. `initialCarries` answers an initializer, `storeCarries` and `storeRetypes` a store. `solved`
 * is the program's fixpoint: a store may ask what a function answers, which rests on that function's locals, or the plan
 * of a member read, which rests on what the object's literal stores.
 */
export function sourceDynamicLocals(
  checker: ts.TypeChecker,
  dynamicCarrier: boolean,
  solved: FixpointQuestions,
  initialCarries: (initializer: ts.Expression) => boolean,
  storeCarries: (write: IdentifierWrite) => boolean,
  storeRetypes: (first: ts.Expression | JsTag, write: IdentifierWrite) => boolean,
): SourceDynamicLocals {
  // The stores other than the declaration's own. A `const` has none that land (each throws).
  const laterStores = (declaration: LocalDeclaration): readonly IdentifierWrite[] | undefined => {
    const list = bindingDeclarationList(declaration);
    return ts.isIdentifier(declaration.name) && !(list && isConstantDeclarationList(list))
      ? preparedOtherWrites(checker, declaration.name)
      : [];
  };
  const widens = solved((declaration: LocalDeclaration): boolean => {
    const stores = laterStores(declaration);
    // What a pattern reads has the type of the name it gives it to.
    const initializer = createdWith(declaration) ?? (ts.isBindingElement(declaration) ? declaration.name : undefined);
    return (
      dynamicCarrier &&
      (isHoistedVar(declaration, checker) ||
        isEntryLexical(declaration, checker) ||
        // Created with a value the lane has no typed slot for, and stored into again (or its stores are unknown).
        (stores?.length !== 0 && slotlessInitializer(checker, initializer)) ||
        // (#8135) A declaration in a `with` body initializes through the object environment, on the carrier.
        isInWithBody(declaration) ||
        // Created with a value of one known type, and a store may be of another.
        (initializer !== undefined && stores?.some((write) => storeRetypes(initializer, write)) === true) ||
        (stores ?? []).some(storeCarries))
    );
  });
  // Whether the local holds numbers if no store is the dynamic value (`widens`). This rests on no answer of the fixpoint,
  // which takes only questions whose "yes" never makes another one "no".
  const storesNumbersFirst = remembered((declaration: LocalDeclaration): boolean => {
    if (!dynamicCarrier || !ts.isVariableDeclaration(declaration) || declaration.initializer) return false;
    const { parent: list } = declaration;
    if (!ts.isVariableDeclarationList(list) || ts.isForInStatement(list.parent) || ts.isForOfStatement(list.parent))
      return false;
    const stores = laterStores(declaration);
    if (!stores?.length || stores.some((write) => storeRetypes("number", write))) return false;
    const symbol = checker.getSymbolAtLocation(declaration.name);
    const local = symbol && localOf(symbol, declaration.getSourceFile(), stores, checker);
    return local !== undefined && isStoredBeforeRead(declaration, local);
  });
  const mayCarry = solved((declaration: LocalDeclaration): boolean => {
    const initializer = createdWith(declaration);
    if (widens(declaration)) return true;
    if (initializer !== undefined) return initialCarries(initializer);
    if (storesNumbersFirst(declaration)) return false;
    if (ts.isBindingElement(declaration)) return true;
    // Without an initializer a local starts as `undefined`, but its loop binds a head: on the lane to the dynamic value,
    // by for-of (#9109) and by for-in, whose keys are strings to the checker. Off
    // the lane the slot has the type of what the loop gives.
    const { parent: loop } = declaration.parent;
    return dynamicCarrier || !(ts.isForInStatement(loop) || ts.isForOfStatement(loop));
  });
  return {
    carries: (declaration) => isUnannotated(declaration) && mayCarry(declaration),
    widened: (declaration) => isUnannotated(declaration) && widens(declaration),
    holdsLateNumbers: (declaration) =>
      isUnannotated(declaration) && storesNumbersFirst(declaration) && !widens(declaration),
    storesOther: (declaration, first) =>
      isSlotless(first)
        ? dynamicCarrier && isUnannotated(declaration) && laterStores(declaration)?.length !== 0
        : (laterStores(declaration)?.some((write) => storeRetypes(first, write)) ?? true),
  };
}

/**
 * (#7354 L0b) The initializer's value is one the lane has no typed slot for: a string (its representation is the
 * program's own type) and (#7687) `undefined` or `null` (`void 0`, a call of a function without a result). A local
 * created with it and stored into again lives in the carrier.
 */
function slotlessInitializer(checker: ts.TypeChecker, initializer: ts.Expression | undefined): boolean {
  if (initializer === undefined) return false;
  const type = checker.getTypeAtLocation(initializer);
  // (#9232) `c ? "a" : "b"` has a type of its own for each text.
  return (type.isUnion() ? type.types : [type]).every(({ flags }) => (flags & SLOTLESS) !== 0);
}

/** The same of the type that the lowered initializer turned out to have, where the checker knows none. */
const isSlotless = (first: JsValueType): first is "string" | "undefined" | "null" =>
  first === "string" || first === "undefined" || first === "null";

const SLOTLESS = ts.TypeFlags.StringLike | ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Void;
