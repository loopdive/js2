// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The bindings of a trial run. */
import type { Value } from "./values.js";

export class Scope {
  private readonly bindings = new Map<string, Value>();

  /**
   * `isVarScope`: that of a function or of the script, which a `var` below it belongs to. `isStrict`: its code is
   * strict, whatever the code around it is.
   */
  constructor(
    readonly outer?: Scope,
    private readonly isVarScope = false,
    readonly isStrict: boolean = outer?.isStrict ?? false,
  ) {}

  declare(name: string, value: Value): void {
    this.bindings.set(name, value);
  }

  declareVar(name: string, value: Value): void {
    this.varScope().declare(name, value);
  }

  varScope(): Scope {
    return this.isVarScope || !this.outer ? this : this.outer.varScope();
  }

  /** The scope that binds `name`. */
  binder(name: string): Scope | undefined {
    return this.bindings.has(name) ? this : this.outer?.binder(name);
  }

  read(name: string): Value {
    return this.bindings.get(name);
  }

  /** A store to a name that nothing binds makes a global. */
  store(name: string, value: Value): void {
    (this.binder(name) ?? this.global()).declare(name, value);
  }

  /** The outermost scope, which stands for the global object too: a guess for a `let`, which is no member of it. */
  global(): Scope {
    return this.outer?.global() ?? this;
  }
}
