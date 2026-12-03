// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7687) Which function-level locals from-ast widens to the dynamic carrier on the native dynamic lane, for the
 * provenance (`source-dynamic-provenance.ts`).
 *
 * from-ast types a local from the value it is created with (or its syntactic annotation, never a JSDoc tag:
 * `syntacticAnnotation`) unless the resolver hook `localNeedsDynamicCarrier` widens it: a hoisted `var` (read before
 * it is written), a local stored into again whose first value has no typed slot on the lane, and a local a later
 * store of which is evidently the dynamic value. The join is typed-or-dynamic only: a typed store of another type
 * (`var n = 0; n = "s"`) is still refused by name, by from-ast, and so is a dynamic store there is no evidence for
 * (a member of a value the checker types, a script `var`'s dynamic home, a function's dynamic result).
 *
 * The locals whose stores pass values among themselves are answered together, as the least fixpoint over them: all
 * start assumed typed, and one that is then evidently dynamic leaves the assumption, until none does. A typed copy
 * cycle (`t = a + b; a = b; b = t`) so stays typed, and one dynamic value anywhere in it widens all of it.
 */
import { ts } from "../ts-api.js";
import type { IdentifierWrite } from "../shared/binding-writes.js";
import { preparedOtherWrites } from "./module-binding-script-var.js";
import { syntacticAnnotation } from "./select-expression-structure.js";
import { isHoistedVar } from "./function-hoisting.js";

/** A local's answer: `evident`, its value is known to be the dynamic value; `carrier`, from-ast widens it. */
export interface LocalStorage {
  readonly evident: boolean;
  readonly carrier: boolean;
}

const TYPED: LocalStorage = { evident: false, carrier: false };

/** What a pass of the fixpoint does not change about a local. */
interface LocalFacts {
  readonly declaration: ts.VariableDeclaration;
  readonly hoisted: boolean;
  /** Created with a value the lane has no typed slot for, and stored into again (or its stores are unknown). */
  readonly slotlessRewritten: boolean;
  /** The stores other than the declaration's own. A `const` has none that land (each throws). */
  readonly stores: readonly IdentifierWrite[];
}

export interface SourceDynamicLocals {
  /** A read of the local inside a value being answered: a local not answered yet joins the locals being solved. */
  readonly evident: (declaration: ts.VariableDeclaration) => boolean;
  /** The local's answer. */
  readonly storage: (declaration: ts.VariableDeclaration) => LocalStorage;
}

/** The locals of a program. `initialEvident` answers an initializer, `storeEvident` a store. */
export function sourceDynamicLocals(
  checker: ts.TypeChecker,
  dynamicCarrier: boolean,
  initialEvident: (initializer: ts.Expression) => boolean,
  storeEvident: (write: IdentifierWrite) => boolean,
): SourceDynamicLocals {
  const answers = new Map<ts.VariableDeclaration, LocalStorage>();
  // The locals being solved, in joining order, and those of them still assumed typed.
  let solving: LocalFacts[] | undefined;
  const assumedTyped = new Set<ts.VariableDeclaration>();
  const facts = (declaration: ts.VariableDeclaration): LocalFacts => {
    const stores =
      ts.isIdentifier(declaration.name) && (declaration.parent.flags & ts.NodeFlags.Const) === 0
        ? preparedOtherWrites(checker, declaration.name)
        : [];
    return {
      declaration,
      hoisted: isHoistedVar(declaration, checker),
      slotlessRewritten: stores?.length !== 0 && slotlessInitializer(checker, declaration),
      stores: stores ?? [],
    };
  };
  const answer = ({ declaration, hoisted, slotlessRewritten, stores }: LocalFacts): LocalStorage => {
    const carrier = dynamicCarrier && (hoisted || slotlessRewritten || stores.some(storeEvident));
    const { initializer } = declaration;
    // Without an initializer a local starts as `undefined`; a for-in or for-of head is bound by its loop.
    const unbound = initializer === undefined && !isLoopHead(declaration);
    return { carrier, evident: carrier || unbound || (initializer !== undefined && initialEvident(initializer)) };
  };
  const join = (declaration: ts.VariableDeclaration, members: LocalFacts[]): void => {
    assumedTyped.add(declaration);
    members.push(facts(declaration));
  };
  // Each pass answers every member (one joining meanwhile too), so the last answers all under the final assumption.
  const solve = (first: ts.VariableDeclaration): void => {
    const members: LocalFacts[] = [];
    const solved = new Map<ts.VariableDeclaration, LocalStorage>();
    solving = members;
    join(first, members);
    try {
      for (let changed = true; changed; ) {
        changed = false;
        for (const member of members) {
          const storage = answer(member);
          solved.set(member.declaration, storage);
          if (storage.evident && assumedTyped.delete(member.declaration)) changed = true;
        }
      }
    } finally {
      solving = undefined;
      assumedTyped.clear();
    }
    solved.forEach((storage, declaration) => answers.set(declaration, storage));
  };
  const storage = (declaration: ts.VariableDeclaration): LocalStorage => {
    if (syntacticAnnotation(declaration) !== undefined) return TYPED;
    if (!answers.has(declaration)) solve(declaration);
    return answers.get(declaration)!;
  };
  const evident = (declaration: ts.VariableDeclaration): boolean => {
    if (solving === undefined || answers.has(declaration)) return storage(declaration).evident;
    if (syntacticAnnotation(declaration) !== undefined || assumedTyped.has(declaration)) return false;
    // Not assumed typed and not answered: one of the locals being solved that left the assumption, or a new one.
    if (solving.some((member) => member.declaration === declaration)) return true;
    join(declaration, solving);
    return false;
  };
  return { evident, storage };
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
