// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { ts } from "../../ts-api.js";

/** Source-ordered field work owned by one class constructor `_init`. */
export interface IrClassInstanceInitializer {
  readonly declaration: ts.PropertyDeclaration;
  readonly expression: ts.Expression;
  readonly fieldName: string;
  readonly sourceOrdinal: number;
}
