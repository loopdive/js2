// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8619 — the method that Temporal adds to Date.
import { createTemporalInstant } from "./create.js";
import { epochMillisecondsToNanoseconds } from "./epoch.js";
import type { Instant } from "./instant.js";
import { getDateValue } from "../shared/intrinsics.js";

/** Only its method is used. A class body is strict code in a linked script too, so the method gets a primitive receiver as it is. */
export class LegacyDate {
  toTemporalInstant(this: Date): Instant {
    return createTemporalInstant(epochMillisecondsToNanoseconds(getDateValue(this)));
  }
}
