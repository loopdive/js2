// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { BuildPreference, LaneWidth } from "../../shared/contracts/build-preference.js";
import type { LoopSharing } from "../passes/contracts/loop-sharing.js";
import type { IrGvnMode } from "../passes/contracts/gvn.js";

export interface IrPreparationControls {
  readonly gvnMode: IrGvnMode;
  readonly ownership: boolean;
  readonly escape: boolean;
  readonly verifyIntermediateAllocations: boolean;
  readonly verifyDominanceNaive: boolean;
  /** (#9027) What the passes may spend on second versions of code. */
  readonly prefer?: BuildPreference;
  /** (#8495) How wide a vector is. Absent: 128. */
  readonly laneWidth?: LaneWidth;
  /** (#9356) The program checks at run time what the compiler has proven. For tests. */
  readonly checkProofs?: boolean;
  /** (#8599) Loops with independent passes get a form that threads can run. For a host that has some. */
  readonly sharesLoops?: LoopSharing;
}
