// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { EMBEDDER_RANDOM } from "../../src/shared/contracts/host-random.js";
import { EMBEDDER_CLOCK, EMBEDDER_MONOTONIC_CLOCK, EMBEDDER_WAKE } from "../../src/shared/contracts/host-time.js";

/** What a program that may read the time asks of its host (#9195), or that waits (#9257), which is never resumed, or draws bits. */
export const HOST_CLOCK = {
  [EMBEDDER_CLOCK.module]: {
    [EMBEDDER_CLOCK.name]: Date.now,
    [EMBEDDER_MONOTONIC_CLOCK.name]: () => performance.now(),
    [EMBEDDER_WAKE.name]: () => {},
    [EMBEDDER_RANDOM.name]: () => 4,
  },
};

/** What the instance with these exports printed so far. */
export function stdoutOf(exports: WebAssembly.Exports): string {
  const length = (exports.__stdout_prepare as () => number)();
  const char = exports.__stdout_char as (at: number) => number;
  return String.fromCharCode(...Array.from({ length }, (_, at) => char(at)));
}

/** What a Prepared program that runs as it starts printed (`compilePreparedBenchmark`), and then what `use` made it print. */
export function printedBy(binary: Uint8Array, use: (exports: WebAssembly.Exports) => void = () => {}): string {
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource), HOST_CLOCK);
  use(exports);
  return stdoutOf(exports);
}
