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

/** (#9916) States that grow out of one another share this map: each sees the entries up to its own size. */
type Variables = Map<string, Variable & { readonly place: number }>;

export class Known {
  static readonly NOTHING = Known.of([]);

  /** The first `size` entries of `shared` are the variables that surely have a value. */
  private constructor(
    private readonly shared: Variables,
    private readonly size: number,
  ) {}

  private static of(variables: Iterable<readonly [string, Variable]>): Known {
    const own: Variables = new Map();
    for (const [name, variable] of new Map(variables)) own.set(name, { ...variable, place: own.size });
    return new Known(own, own.size);
  }

  private variable(name: string): Variable | undefined {
    const found = this.shared.get(name);
    return found && found.place < this.size ? found : undefined;
  }

  private *variables(): Iterable<readonly [string, Variable]> {
    for (const entry of this.shared) {
      if (entry[1].place >= this.size) return;
      yield entry;
    }
  }

  names(): readonly string[] {
    return [...this.variables()].map(([name]) => name);
  }

  has(name: string): boolean {
    return this.variable(name) !== undefined;
  }

  typeOf(name: string): ValueType | undefined {
    return this.variable(name)?.type;
  }

  excludes(name: string, kind: string): boolean {
    return this.variable(name)?.isNot.has(kind) ?? false;
  }

  /** `name` gets a new value, of the type `type` if that is not the same everywhere. */
  with(name: string, type?: ValueType): Known {
    const { shared, size } = this;
    const before = this.variable(name);
    if (before && before.type === type && before.isNot.size === 0) return this;
    if (shared.size > size || before) return Known.of([...this.variables(), [name, { type, isNot: ANY }]]);
    shared.set(name, { type, isNot: ANY, place: size });
    return new Known(shared, size + 1);
  }

  without(names: ReadonlySet<string>): Known {
    return this.changed((name, variable) => (names.has(name) ? undefined : variable));
  }

  learning(facts: readonly Fact[]): Known {
    if (facts.length === 0) return this;
    return this.changed((name, variable) => {
      const kinds = facts.filter((fact) => fact.name === name).map(({ isNot }) => isNot);
      return kinds.length ? { ...variable, isNot: new Set([...variable.isNot, ...kinds]) } : variable;
    });
  }

  /** `names` can have other values here, of the types that they have. */
  forgetting(names: ReadonlySet<string>): Known {
    return this.changed((name, variable) =>
      names.has(name) && variable.isNot.size ? { ...variable, isNot: ANY } : variable,
    );
  }

  /** What holds where control comes from here or from `other`. */
  or(other: Known): Known {
    if (other.shared === this.shared) return other.size < this.size ? other : this;
    return this.changed((name, { type, isNot }) => {
      const there = other.variable(name);
      if (!there || there.type !== type) return undefined;
      return { type, isNot: new Set([...isNot].filter((kind) => there.isNot.has(kind))) };
    });
  }

  /** What holds here once other code has run that assigns `names`, and that knows `cleaned` at its end by itself. */
  followedBy(names: ReadonlySet<string>, cleaned: Known = Known.NOTHING): Known {
    const kept = this.changed((name, variable) => {
      const { type, isNot } = cleaned.variable(name) ?? { isNot: ANY };
      if (!names.has(name)) return { ...variable, isNot: new Set([...variable.isNot, ...isNot]) };
      // The code can have given it a value of another type.
      return variable.type && !type ? undefined : { type, isNot };
    });
    return Known.of([...cleaned.variables(), ...kept.variables()]);
  }

  private changed(change: (name: string, variable: Variable) => Variable | undefined): Known {
    const variables: [string, Variable][] = [];
    let isOther = false;
    for (const [name, variable] of this.variables()) {
      const next = change(name, variable);
      isOther ||= next !== variable;
      if (next) variables.push([name, next]);
    }
    return isOther ? Known.of(variables) : this;
  }
}

/** Undefined where control does not get to. */
export type Bound = Known | undefined;

/** What is known where two ways meet. */
export const meet = (left: Bound, right: Bound): Bound => (left && right ? left.or(right) : (left ?? right));
