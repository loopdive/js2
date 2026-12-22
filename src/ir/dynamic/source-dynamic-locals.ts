// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7687) Which function-level locals from-ast widens to the dynamic carrier on the native dynamic lane, for the
 * provenance (`source-dynamic-provenance.ts`).
 *
 * from-ast types a local from the value it is created with (or its syntactic annotation, never a JSDoc tag:
 * `syntacticAnnotation`) unless the resolver hook `localNeedsDynamicCarrier` widens it: a hoisted `var` (read before
 * it is written), a local stored into again whose first value has no typed slot on the lane, a local created with a
 * primitive and later stored a value that is known to be, or on some path is, of another type (`var n = 0; n = "s"`,
 * `n = c ? "s" : 1`), and a local a later store of which may be the dynamic value as its function shows (provenance's
 * `in-function` question). (#8049) That covers `=` and `+=` of a member or element read (`sum += arr[i]`: `+`
 * concatenates, so the local must hold the value itself, never its ToNumber); a ToNumeric compound (`-=`, `++`) stores
 * a number and never widens a number. Still refused by name, by from-ast: a dynamic store only the program shows (a
 * script `var`'s dynamic home, a function's dynamic result), and a read the checker narrows to the local's own type of
 * a local created with a value of several types (`let u = c ? "a" : 1; if (typeof u === "number") n = u`).
 *
 * The locals whose stores pass values among themselves are answered together, as the least fixpoint over them: all
 * start assumed typed, and one that then may hold the dynamic value leaves the assumption, until none does. A typed
 * copy cycle (`t = a + b; a = b; b = t`) so stays typed, and one dynamic value anywhere in it widens all of it.
 */
import { identifierWriteFact, identifierWriteTag, jsTagsOfFact, type TypeOracle } from "../../checker/oracle.js";
import { ts } from "../../ts-api.js";
import type { IdentifierWrite } from "../../shared/binding-writes.js";
import { isInWithBody } from "../../shared/var-declaration-lists.js";
import { HETEROGENEOUS_PRIMITIVE_SLOT_TAGS } from "../modules/heterogeneous-module-bindings.js";
import { preparedOtherWrites } from "../modules/module-binding-script-var.js";
import { syntacticAnnotation } from "../functions/effective-type-annotations.js";
import { isHoistedVar } from "../functions/function-hoisting.js";

/** A local's answer: `carries`, its value may be the dynamic value; `carrier`, from-ast widens it. */
export interface LocalStorage {
  readonly carries: boolean;
  readonly carrier: boolean;
}

const TYPED: LocalStorage = { carries: false, carrier: false };

/** What a pass of the fixpoint does not change about a local. */
interface LocalFacts {
  readonly declaration: ts.VariableDeclaration;
  readonly hoisted: boolean;
  /** Created with a value the lane has no typed slot for, and stored into again (or its stores are unknown). */
  readonly slotlessRewritten: boolean;
  /** Created with a primitive, and a store may be of another known type. */
  readonly retyped: boolean;
  /** The stores other than the declaration's own. A `const` has none that land (each throws). */
  readonly stores: readonly IdentifierWrite[];
}

/** The locals solved together, in joining order, and those of them still assumed typed. */
interface LocalSolution {
  readonly members: LocalFacts[];
  readonly assumedTyped: Set<ts.VariableDeclaration>;
}

export interface SourceDynamicLocals {
  /** A read of the local inside a value being answered: a local not answered yet joins the locals being solved. */
  readonly carries: (declaration: ts.VariableDeclaration) => boolean;
  /** The local's answer. */
  readonly storage: (declaration: ts.VariableDeclaration) => LocalStorage;
}

/** The locals of a program. `initialCarries` answers an initializer, `storeCarries` a store. */
export function sourceDynamicLocals(
  checker: ts.TypeChecker,
  oracle: TypeOracle,
  dynamicCarrier: boolean,
  initialCarries: (initializer: ts.Expression) => boolean,
  storeCarries: (write: IdentifierWrite) => boolean,
): SourceDynamicLocals {
  const answers = new Map<ts.VariableDeclaration, LocalStorage>();
  // The locals being solved. (#8369) A store that reads a number vector asks for that vector's proof, which may ask for
  // other locals: they are solved on their own, since the answer they get is final and this one's assumption is not.
  let solving: LocalSolution | undefined;
  const facts = (declaration: ts.VariableDeclaration): LocalFacts => {
    const stores =
      ts.isIdentifier(declaration.name) && (declaration.parent.flags & ts.NodeFlags.Const) === 0
        ? preparedOtherWrites(checker, declaration.name)
        : [];
    const { initializer } = declaration;
    return {
      declaration,
      hoisted: isHoistedVar(declaration, checker),
      slotlessRewritten: stores?.length !== 0 && slotlessInitializer(checker, declaration),
      retyped: initializer !== undefined && stores?.some((write) => storeRetypes(oracle, initializer, write)) === true,
      stores: stores ?? [],
    };
  };
  const answer = ({ declaration, hoisted, slotlessRewritten, retyped, stores }: LocalFacts): LocalStorage => {
    // (#8135) A declaration in a `with` body initializes through the object environment, on the carrier.
    const carrier =
      dynamicCarrier &&
      (hoisted || slotlessRewritten || retyped || isInWithBody(declaration) || stores.some(storeCarries));
    const { initializer } = declaration;
    // Without an initializer a local starts as `undefined`; a for-in or for-of head is bound by its loop.
    const unbound = initializer === undefined && !isLoopHead(declaration);
    return { carrier, carries: carrier || unbound || (initializer !== undefined && initialCarries(initializer)) };
  };
  const join = (declaration: ts.VariableDeclaration, { members, assumedTyped }: LocalSolution): void => {
    assumedTyped.add(declaration);
    members.push(facts(declaration));
  };
  // Each pass answers every member (one joining meanwhile too), so the last answers all under the final assumption.
  const solve = (first: ts.VariableDeclaration): void => {
    const solution: LocalSolution = { members: [], assumedTyped: new Set() };
    const solved = new Map<ts.VariableDeclaration, LocalStorage>();
    const outer = solving;
    solving = solution;
    join(first, solution);
    try {
      for (let changed = true; changed; ) {
        changed = false;
        for (const member of solution.members) {
          const storage = answer(member);
          solved.set(member.declaration, storage);
          if (storage.carries && solution.assumedTyped.delete(member.declaration)) changed = true;
        }
      }
    } finally {
      solving = outer;
    }
    solved.forEach((storage, declaration) => answers.set(declaration, storage));
  };
  const storage = (declaration: ts.VariableDeclaration): LocalStorage => {
    if (syntacticAnnotation(declaration) !== undefined) return TYPED;
    if (!answers.has(declaration)) solve(declaration);
    return answers.get(declaration)!;
  };
  const carries = (declaration: ts.VariableDeclaration): boolean => {
    if (solving === undefined || answers.has(declaration)) return storage(declaration).carries;
    if (syntacticAnnotation(declaration) !== undefined || solving.assumedTyped.has(declaration)) return false;
    // Not assumed typed and not answered: one of the locals being solved that left the assumption, or a new one.
    if (solving.members.some((member) => member.declaration === declaration)) return true;
    join(declaration, solving);
    return false;
  };
  return { carries, storage };
}

function isLoopHead(declaration: ts.VariableDeclaration): boolean {
  const loop = declaration.parent.parent;
  return ts.isForInStatement(loop) || ts.isForOfStatement(loop);
}

/**
 * (#8391) `initializer` is of one primitive type, and `write` stores a value known to be of another, on some path at
 * least. A value of unknown type is no evidence: whether it is the dynamic value is `storeCarries`' question.
 */
function storeRetypes(oracle: TypeOracle, initializer: ts.Expression, write: IdentifierWrite): boolean {
  const [initialTag, ...otherTags] = jsTagsOfFact(oracle.typeFactOf(initializer));
  if (initialTag === undefined || otherTags.length > 0 || !HETEROGENEOUS_PRIMITIVE_SLOT_TAGS.has(initialTag))
    return false;
  const stored = identifierWriteFact(oracle, write);
  const storedTags =
    stored === undefined ? [identifierWriteTag(oracle, write, initialTag, false)] : [...jsTagsOfFact(stored)];
  return storedTags.some((tag) => tag !== "mixed" && tag !== initialTag);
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
