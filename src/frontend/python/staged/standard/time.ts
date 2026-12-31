// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `time`: the clocks, which the host has. */
import { EMBEDDER_CLOCK, EMBEDDER_MONOTONIC_CLOCK } from "../../../../shared/contracts/host-time.js";

export const TIME = `import _kernels


def time():
    return _kernels.time() / 1000


def perf_counter():
    return _kernels.perf_counter() / 1000


monotonic = perf_counter
`;

export const CLOCKS = `
double __embedder_${EMBEDDER_CLOCK.name}(void);
double __embedder_${EMBEDDER_MONOTONIC_CLOCK.name}(void);
double kernel_time(void) { return __embedder_${EMBEDDER_CLOCK.name}(); }
double kernel_perf_counter(void) { return __embedder_${EMBEDDER_MONOTONIC_CLOCK.name}(); }
`;
