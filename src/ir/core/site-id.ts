// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { IrSourceMapOrigin } from "../../shared/contracts/ir-unit-inventory.js";

/**
 * Where an instruction comes from, for diagnostics, source maps and reports: the file, the line from 1 and the column
 * from 0. An instruction can be without one.
 */
export type IrSiteId =
  | {
      readonly line: number;
      readonly column: number;
      /** (#9513) The offset where the node ends: several begin at one place. */
      readonly end?: number;
      readonly file?: string;
      readonly origin?: never;
    }
  | {
      readonly line: number;
      readonly column: number;
      readonly end?: never;
      readonly file?: never;
      readonly origin: Extract<IrSourceMapOrigin, { kind: "source" }>;
    }
  | {
      readonly line?: never;
      readonly column?: never;
      readonly end?: never;
      readonly file?: never;
      readonly origin: Extract<IrSourceMapOrigin, { kind: "generated" }>;
    };
