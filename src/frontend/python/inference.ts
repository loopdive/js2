// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a function without types returns, which its code tells. */
import { refuse } from "./diagnostics.js";
import { isInstance } from "./classes.js";
import { isOptional, type OptionalTypes } from "./optionals.js";
import type { Node } from "./syntax.js";
import { isList, type ResultType, type ValueType } from "./types.js";

export class Inference {
  private found: ValueType | undefined;
  /** What it returns where it has no value: None, or an `object()`. */
  private nothing: string | undefined;

  private empty: Node | undefined;

  constructor(private readonly optionals: OptionalTypes) {}

  /** The code returns a value of `type` at `at`. */
  add(type: ValueType, at: Node): void {
    this.found ??= type;
    if (this.found !== type) refuse(`it returns ${this.found} or ${type}`, at);
  }

  /** The code returns an empty list, which can be one of any type. */
  addEmpty(at: Node): void {
    this.empty = at;
  }

  addNothing(nothing: string, at: Node): void {
    this.nothing ??= nothing;
    if (this.nothing !== nothing) refuse(`it returns ${this.nothing} or ${nothing}`, at);
  }

  /** The code of a function that never returns has no value either. */
  get type(): ResultType {
    const { found, nothing, empty } = this;
    if (empty && !(found && isList(found))) refuse("nothing says of what the returned empty list is", empty);
    if (!found) return "None";
    // Every instance can be None.
    const hasNothing = (nothing === "None" && isInstance(found)) || (isOptional(found) && found.nothing === nothing);
    return nothing === undefined || hasNothing ? found : this.optionals.of(found, nothing);
  }
}
