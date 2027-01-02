// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The body of `__init__`: what it assigns to `self` are the fields, and nobody else may see it before it has them all. */
import type { InstanceType } from "./classes.js";
import { refuse } from "./diagnostics.js";
import type { Bound, Known } from "./known.js";
import type { Node } from "./syntax.js";

export class Initialization {
  /** Where other code gets the instance, and what is bound there. */
  private readonly shared: { readonly at: Node; readonly bound: Known }[] = [];

  constructor(
    readonly type: InstanceType,
    /** The name of the parameter that holds the instance. */
    readonly self: string,
  ) {}

  /** The name under which the flow analysis keeps a field. */
  keyOf(field: string): string {
    return `${this.self}.${field}`;
  }

  /** The caller or another function sees the instance from here on; `bound` is undefined where control does not get to. */
  share(bound: Bound, at: Node): void {
    if (bound) this.shared.push({ at, bound });
  }

  /** Once the body is translated, and all fields are known. */
  check(): void {
    for (const { bound, at } of this.shared)
      for (const field of this.type.fieldNames)
        if (!bound.has(this.keyOf(field))) refuse(`'${this.keyOf(field)}' may have no value here`, at);
  }
}
