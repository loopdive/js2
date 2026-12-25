// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a function without types returns. */
import { refuse } from "./diagnostics.js";
import type { Node } from "./syntax.js";
import type { ResultType } from "./types.js";

export class Inference {
  private found: ResultType | undefined;

  /** The code returns a value of `type` at `at`. */
  add(type: ResultType, at: Node): void {
    this.found ??= type;
    if (this.found !== type) refuse(`it returns ${this.found} or ${type}`, at);
  }

  /** The code of a function that never returns has no value either. */
  get type(): ResultType {
    return this.found ?? "None";
  }
}
