// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrType } from "../core/types.js";

/** A shared function (`src/ir/objects/shared-functions.ts`): its dynamic parameters, and its result unless dynamic. */
export interface SharedFunction {
  readonly name: string;
  readonly parameters: readonly string[];
  readonly result?: IrType;
}
