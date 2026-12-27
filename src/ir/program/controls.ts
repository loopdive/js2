// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { BuildChoices } from "../../shared/contracts/build-preference.js";
import type { IrGvnMode } from "../passes/contracts/gvn.js";

export interface IrPreparationControls extends BuildChoices {
  readonly gvnMode: IrGvnMode;
  readonly ownership: boolean;
  readonly escape: boolean;
  readonly verifyIntermediateAllocations: boolean;
  readonly verifyDominanceNaive: boolean;
  /** (#9356) The program checks at run time what the compiler has proven. For tests. */
  readonly checkProofs?: boolean;
}
