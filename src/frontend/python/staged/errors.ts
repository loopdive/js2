// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Exceptions that the evaluated program raises at compile time. */
import type { Node } from "../syntax.js";

/** Control surely ends here with this exception. */
export class Raised extends Error {
  constructor(
    readonly exception: string,
    readonly text: string,
    readonly at: Node,
    /** A `raise` of the program or the library, not something that failed. */
    readonly isDeliberate = false,
  ) {
    super(`${exception}: ${text}`);
  }
}

export function raise(exception: string, text: string, at: Node): never {
  throw new Raised(exception, text, at);
}

/** The residual program raises where control gets to, so nothing behind this point runs. */
export class Ended extends Error {}
