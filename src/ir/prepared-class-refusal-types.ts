// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The types the Prepared path's class refusals share: (#7840) the class value rules (`prepared-class-refusals.ts`)
 * and (#7842) the class export rules (`prepared-class-export-refusals.ts`), so neither module imports the other's
 * types.
 */
import type { ts } from "../ts-api.js";
import type { IrUnsupportedCode } from "../shared/contracts/ir-preparation-failure.js";
import type { IrPlanningIdentityContext } from "./planning-identity.js";

export interface ClassRefusal {
  readonly code: IrUnsupportedCode;
  readonly detail: string;
}

/** What the class value rules read of the program. */
export interface ClassValueProgram {
  readonly checker: ts.TypeChecker;
  readonly identity: IrPlanningIdentityContext;
  /** Closures are function objects: the standalone native lane (`source-dynamic-contracts.ts`). */
  readonly functionObjects: boolean;
  /** (#7842) The entry's exports are carrier globals (`exportsCarriers`). */
  readonly carrierExports: boolean;
}
