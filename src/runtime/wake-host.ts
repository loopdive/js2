// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9257) The embedder's side of `EMBEDDER_WAKE`: enters a program again when its next timer is due. */
import { RESUME } from "../shared/contracts/value-bridge-abi.js";

type Exports = Record<string, Function>;

export interface WakeHostOptions {
  /** The program's exports, once its instance exists. */
  exports(): Exports | undefined;
  /** Runs after the program did, also after an error: it may have settled a promise that JavaScript waits for, or printed. */
  afterCall(exports: Exports): void;
  /** What JavaScript sees of an exception that left the program. */
  toHostError(error: unknown, exports: Exports): unknown;
}

/** The longest delay a host's timer takes. The program asks again for the rest. */
const LONGEST_DELAY = 2 ** 31 - 1;

export function createWakeHost({ exports: exportsNow, afterCall, toHostError }: WakeHostOptions): (ms: number) => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wakeAfter = (ms: number): void => {
    clearTimeout(timer);
    if (ms !== Infinity) timer = setTimeout(wake, Math.min(Math.ceil(ms), LONGEST_DELAY));
  };
  const wake = (): void => {
    const exports = exportsNow();
    if (!exports) throw new Error("A timer is due in a program whose imports got no setInstance");
    /** The error is read before the program runs again (`THROWN_VALUE_EXPORTS`). */
    const run = (code: () => void): void => {
      try {
        code();
      } catch (error) {
        throw toHostError(error, exports);
      }
    };
    try {
      try {
        run(() => exports[RESUME]!());
      } finally {
        run(() => afterCall(exports));
      }
    } catch (error) {
      // Like the callback of any timer, one that throws does not keep the others from running.
      wakeAfter(0);
      throw error;
    }
  };
  return wakeAfter;
}
