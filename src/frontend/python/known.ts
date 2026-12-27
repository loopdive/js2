// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What is known about variables at one place of the code: which have a value, and what that value is not. */
import type { ValueType } from "./types.js";

/** The value of the variable `name` is not of the type with the key `isNot`, or not None. */
export interface Fact {
  readonly name: string;
  readonly isNot: string;
}

interface Variable {
  /** In a function without types, where one variable can hold values of several types: that of its value here. */
  readonly type?: ValueType;
  readonly isNot: ReadonlySet<string>;
}

const ANY: ReadonlySet<string> = new Set();

export class Known {
  static readonly NOTHING = new Known(new Map());

  /** The variables that surely have a value. */
  private constructor(private readonly variables: ReadonlyMap<string, Variable>) {}

  has(name: string): boolean {
    return this.variables.has(name);
  }

  typeOf(name: string): ValueType | undefined {
    return this.variables.get(name)?.type;
  }

  excludes(name: string, kind: string): boolean {
    return this.variables.get(name)?.isNot.has(kind) ?? false;
  }

  /** `name` gets a new value, of the type `type` if that is not the same everywhere. */
  with(name: string, type?: ValueType): Known {
    return new Known(new Map(this.variables).set(name, { type, isNot: ANY }));
  }

  without(names: ReadonlySet<string>): Known {
    return this.changed((name, variable) => (names.has(name) ? undefined : variable));
  }

  learning(facts: readonly Fact[]): Known {
    return this.changed((name, variable) => {
      const kinds = facts.filter((fact) => fact.name === name).map(({ isNot }) => isNot);
      return kinds.length ? { ...variable, isNot: new Set([...variable.isNot, ...kinds]) } : variable;
    });
  }

  /** `names` can have other values here, of the types that they have. */
  forgetting(names: ReadonlySet<string>): Known {
    return this.changed((name, variable) => (names.has(name) ? { ...variable, isNot: ANY } : variable));
  }

  /** What holds where control comes from here or from `other`. */
  or(other: Known): Known {
    return this.changed((name, { type, isNot }) => {
      const there = other.variables.get(name);
      if (!there || there.type !== type) return undefined;
      return { type, isNot: new Set([...isNot].filter((kind) => there.isNot.has(kind))) };
    });
  }

  /** What holds here once other code has run that assigns `names`, and that knows `cleaned` at its end by itself. */
  followedBy(names: ReadonlySet<string>, cleaned: Known = Known.NOTHING): Known {
    const kept = this.changed((name, variable) => {
      const { type, isNot } = cleaned.variables.get(name) ?? { isNot: ANY };
      if (!names.has(name)) return { ...variable, isNot: new Set([...variable.isNot, ...isNot]) };
      // The code can have given it a value of another type.
      return variable.type && !type ? undefined : { type, isNot };
    });
    return new Known(new Map([...cleaned.variables, ...kept.variables]));
  }

  private changed(change: (name: string, variable: Variable) => Variable | undefined): Known {
    const variables = new Map<string, Variable>();
    for (const [name, variable] of this.variables) {
      const next = change(name, variable);
      if (next) variables.set(name, next);
    }
    return new Known(variables);
  }
}

/** Undefined where control does not get to. */
export type Bound = Known | undefined;

/** What is known where two ways meet. */
export const meet = (left: Bound, right: Bound): Bound => (left && right ? left.or(right) : (left ?? right));
