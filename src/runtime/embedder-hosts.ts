// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The hosts of the services a program imports from its embedder: (#9168) its page, its clocks, (#9257) its alarm
 * clock and (#9387) its random bits. */
import type { ImportIntent } from "../index.js";
import { type PageStrings } from "./page-line.js";
import { PageHost, type PageOptions, type ProgramExports } from "./page-host.js";
import { createRandomHost } from "./random-host.js";
import { settleAfterCall } from "./value-bridge.js";
import { createWakeHost, type WakeHostOptions } from "./wake-host.js";

export interface Embedder {
  readonly strings?: PageStrings;
  readonly page: PageOptions | undefined;
  readonly clock: () => number;
  readonly exports: ProgramExports;
  readonly toHostError: WakeHostOptions["toHostError"];
}

/** The largest time of a `Date`, before and after 1970. */
const LONGEST_TIME = 8_640_000_000_000_000;

/** The clock in `deps.dateNow`, which is read once, or the platform's. */
export function embedderClock(dateNow: unknown): () => number {
  // Asked by its name each time: a test may set the platform's clock.
  if (typeof dateNow !== "function") return () => Date.now();
  return () => {
    const time: unknown = dateNow();
    if (typeof time !== "number" || !(Math.abs(time) <= LONGEST_TIME))
      throw new TypeError("clock@1 deps.dateNow must return a finite number within the TimeClip range");
    return time;
  };
}

/** The function behind an import of `intent`. */
export function hostService(
  { type }: ImportIntent,
  { page, strings, clock, exports, toHostError }: Embedder,
): (number: number) => unknown {
  switch (type) {
    case "date_now":
      return clock;
    case "monotonic_now":
      return () => performance.now();
    case "wake_after":
      return createWakeHost({
        exports,
        afterCall: settleAfterCall,
        toHostError,
      });
    case "random_bits":
      return createRandomHost();
    case "js_host":
      throw new TypeError("JS host imports need a named binding");
    case "direct_intl":
      throw new TypeError("Direct Intl imports need a named binding");
    case "direct_dom":
      throw new TypeError("Direct DOM imports need a named binding");
    case "page_exchange":
      return new PageHost(page ?? {}, exports, strings).exchange;
  }
}
