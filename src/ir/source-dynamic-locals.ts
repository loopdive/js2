// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7687) Whether a function-level local holds the dynamic value on the native dynamic lane, for the provenance
 * (`source-dynamic-provenance.ts`), and whether from-ast widens it to the carrier for that.
 *
 * from-ast types a local from the value it is created with (or its syntactic annotation, never a JSDoc tag:
 * `syntacticAnnotation`) unless the resolver hook `localNeedsDynamicCarrier` widens it: a hoisted `var` (read before
 * it is written), and a local stored into again whose first value has no typed slot on the lane or a later store of
 * which may be the dynamic value. The join is typed-or-dynamic only: a typed store of another type
 * (`var n = 0; n = "s"`) is still refused by name, by from-ast.
 *
 * The locals whose stores pass values among themselves are answered together, as the least fixpoint over them: all
 * start assumed typed, and one whose value may then be the dynamic value leaves the assumption, until none does. A
 * typed copy cycle (`t = a + b; a = b; b = t`) so stays typed, and one dynamic value anywhere in it widens all of it.
 * The fixpoint covers locals only: a cycle through a script `var` or a function result is answered by those
 * questions' own memo, where a local still being answered counts as dynamic (`var g = 1; … a = g; g = a;` widens
 * `a`).
 */
import { ts } from "../ts-api.js";
import type { IdentifierWrite } from "../shared/binding-writes.js";
import { preparedLaterWrites } from "./module-binding-script-var.js";
import { syntacticAnnotation } from "./select-expression-structure.js";
import { isHoistedVar } from "./function-hoisting.js";

/**
 * A local's answer, one record so the resolver hook and the provenance cannot disagree: `evident`, there is evidence
 * that its value is the dynamic value; `carrier`, from-ast widens it to the carrier.
 */
export interface LocalStorage {
  readonly evident: boolean;
  readonly carrier: boolean;
}

/** A local still being answered counts as dynamic. */
const PENDING: LocalStorage = { evident: true, carrier: true };
const ANNOTATED: LocalStorage = { evident: false, carrier: false };

/** What a pass of the fixpoint does not change about a local. */
interface LocalFacts {
  readonly declaration: ts.VariableDeclaration;
  readonly annotated: boolean;
  readonly hoisted: boolean;
  /**
   * The stores after the declaration; `undefined` when unknown. A `const` has none that land (each throws), and
   * from-ast never widens it.
   */
  readonly stores: readonly IdentifierWrite[] | undefined;
  readonly slotlessInitializer: boolean;
}

/** The locals answered together: each `join`s assumed typed, and `solve` takes out those that may be dynamic. */
class LocalGroup {
  private readonly typed = new Set<ts.VariableDeclaration>();
  private readonly members: LocalFacts[] = [];

  constructor(private readonly answers: Map<ts.VariableDeclaration, LocalStorage>) {}

  assumesTyped(declaration: ts.VariableDeclaration): boolean {
    return this.typed.has(declaration);
  }

  join(facts: LocalFacts): void {
    this.answers.set(facts.declaration, PENDING);
    this.typed.add(facts.declaration);
    this.members.push(facts);
  }

  /** Each pass answers every member (one joining meanwhile too), so the last answers all under the final assumption. */
  solve(answer: (facts: LocalFacts) => LocalStorage): void {
    const solved = new Map<ts.VariableDeclaration, LocalStorage>();
    for (let changed = true; changed; ) {
      changed = false;
      for (const facts of this.members) {
        const storage = answer(facts);
        solved.set(facts.declaration, storage);
        if (storage.evident && this.typed.delete(facts.declaration)) changed = true;
      }
    }
    solved.forEach((storage, declaration) => this.answers.set(declaration, storage));
  }
}

export interface SourceDynamicLocals {
  /** A read of the local inside a value being answered: a local not answered yet joins the group being solved. */
  readonly read: (declaration: ts.VariableDeclaration) => boolean;
  /** The local's answer. */
  readonly storage: (declaration: ts.VariableDeclaration) => LocalStorage;
  /** Runs `answer` outside the group being solved, where its members read as dynamic. */
  readonly outside: <V>(answer: () => V) => V;
}

/**
 * The locals of a program. `initialEvident` answers an initializer, `storeEvident` a later store; `isolated` runs a
 * group's solution as a question of its own (the provenance's `once`).
 */
export function sourceDynamicLocals(
  checker: ts.TypeChecker,
  dynamicCarrier: boolean,
  initialEvident: (initializer: ts.Expression) => boolean,
  storeEvident: (write: IdentifierWrite) => boolean,
  isolated: <V>(answer: () => V) => V,
): SourceDynamicLocals {
  const answers = new Map<ts.VariableDeclaration, LocalStorage>();
  let active: LocalGroup | undefined;
  const within = <V>(group: LocalGroup | undefined, answer: () => V): V => {
    const outer = active;
    active = group;
    try {
      return answer();
    } finally {
      active = outer;
    }
  };
  const facts = (declaration: ts.VariableDeclaration): LocalFacts => ({
    declaration,
    annotated: syntacticAnnotation(declaration) !== undefined,
    hoisted: isHoistedVar(declaration, checker),
    stores:
      ts.isIdentifier(declaration.name) && (declaration.parent.flags & ts.NodeFlags.Const) === 0
        ? preparedLaterWrites(checker, declaration.name)
        : [],
    slotlessInitializer: slotlessInitializer(checker, declaration),
  });
  const answer = ({ declaration, annotated, hoisted, stores, slotlessInitializer }: LocalFacts): LocalStorage => {
    if (annotated) return ANNOTATED;
    const storesNeedCarrier =
      stores === undefined || (stores.length > 0 && (slotlessInitializer || stores.some(storeEvident)));
    const carrier = dynamicCarrier && (hoisted || storesNeedCarrier);
    return {
      carrier,
      evident: carrier || declaration.initializer === undefined || initialEvident(declaration.initializer),
    };
  };
  const storage = (declaration: ts.VariableDeclaration): LocalStorage => {
    const known = answers.get(declaration);
    if (known !== undefined) return known;
    const group = new LocalGroup(answers);
    group.join(facts(declaration));
    isolated(() => within(group, () => group.solve(answer)));
    return answers.get(declaration)!;
  };
  const read = (declaration: ts.VariableDeclaration): boolean => {
    if (active?.assumesTyped(declaration)) return false;
    if (active === undefined || answers.has(declaration)) return storage(declaration).evident;
    active.join(facts(declaration));
    return false;
  };
  return { read, storage, outside: (answer) => within(undefined, answer) };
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
