// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The page's side of the errors that cross to a program and back. `ir-option/page-errors.ts` is the program's. */
import { ERROR_SLOTS, type WireError } from "../shared/contracts/page-abi.js";
import type { Holder } from "./page-values.js";
import { hostError } from "./thrown-value.js";

export class PageErrors {
  /** The last errors that crossed, each in the place that its number says. */
  private readonly kept: { readonly error: Holder; readonly number: number }[] = [];
  private count = 0;

  toProgram(error: Holder, isDomException: boolean): WireError {
    const number = this.kept.find((entry) => entry?.error === error)?.number ?? this.keep(error, 2 * this.count++ + 1);
    return [String(error.name), String(error.message), isDomException, number];
  }

  fromProgram([name, message, , number]: WireError): Holder {
    const known = this.kept[number % ERROR_SLOTS];
    if (known?.number === number && String(known.error.name) === name && String(known.error.message) === message)
      return known.error;
    const error = hostError(name, message);
    this.keep(error, number);
    return error;
  }

  private keep(error: Holder, number: number): number {
    this.kept[number % ERROR_SLOTS] = { error, number };
    return number;
  }
}
