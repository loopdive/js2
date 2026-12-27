// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a function without types returns, which its code tells. */
import { refuse } from "./diagnostics.js";
import { isInstance } from "./classes.js";
import { isOptional, type OptionalTypes } from "./optionals.js";
import type { PythonModule } from "./module.js";
import { match, widest } from "./open-types.js";
import type { Node } from "./syntax.js";
import { INTEGER, isList, OBJECT, type ResultType, type ValueType } from "./types.js";
import { UNFINISHED } from "./versions.js";

export class Inference {
  private found: ValueType | undefined;
  /** What it returns where it has no value: None, or an `object()`. */
  private nothing: string | undefined;

  private empty: Node | undefined;
  /** It returns values that only the type of all objects has in common. */
  private isMixed = false;
  /** Some of what it returns is not known yet. */
  isPartial = false;

  /** `takesObjects`: the function can return an object if its values have no type in common. */
  constructor(
    private readonly optionals: OptionalTypes,
    private readonly module: PythonModule,
    private readonly takesObjects = false,
  ) {}

  /** The code returns a value of `type` at `at`. */
  add(type: ValueType, at: Node): void {
    this.found ??= type;
    if (this.found === type) return;
    match(this.module.objects?.knowledge, this.found, type);
    const whole = widest(this.module, this.found, type);
    if (whole) this.found = whole;
    else if (this.takesObjects) this.isMixed = true;
    else refuse(`it returns ${this.found} or ${type}`, at);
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
    const isUnknown = empty && !(found && isList(found));
    const isObject = found === OBJECT || (this.takesObjects && found === INTEGER && nothing !== undefined);
    if (this.isMixed || isObject || (isUnknown && this.takesObjects)) return OBJECT;
    if (isUnknown) refuse("nothing says of what the returned empty list is", empty);
    if (!found) {
      if (this.isPartial) throw UNFINISHED;
      return "None";
    }
    // Every instance can be None.
    const hasNothing = (nothing === "None" && isInstance(found)) || (isOptional(found) && found.nothing === nothing);
    return nothing === undefined || hasNothing ? found : this.optionals.of(found, nothing);
  }
}
