// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Exceptions that the evaluated program raises at compile time. */
import type { Node } from "../syntax.js";
import type { Instance, Scalar, Value } from "./values.js";

/** Control surely ends here with this exception. */
export class Raised extends Error {
  constructor(
    readonly exception: string,
    readonly text: string,
    readonly at: Node,
    /** Materialize a builtin failure at most once, even across nested handlers. */
    public value?: Instance,
    /** What it is made with, if that is not the text. */
    readonly args?: readonly Value[],
    /** Only uncaught Python exceptions need a display string. */
    readonly describe?: () => Scalar,
  ) {
    super(`${exception}: ${text}`);
  }
}

export function raise(exception: string, text: string, at: Node, args?: readonly Value[]): never {
  throw new Raised(exception, text, at, undefined, args);
}

/** What only a pass of `loop` sets is used behind it: evaluated again, the first pass has to run ahead of the loop. */
export class NeedsFirstPass extends Error {
  constructor(readonly loop: Node) {
    super();
  }
}

/** The residual program raises where control gets to, so nothing behind this point runs. */
export class Ended extends Error {}
