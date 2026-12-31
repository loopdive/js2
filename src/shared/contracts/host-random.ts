// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9387) The random numbers of the global `crypto`. Only the host makes them, by its secure generator: the program has
 * no fallback, because a caller could not tell a guessable number from a secret one (#4569).
 */
import { VALUE_BRIDGE_PREFIX } from "./value-bridge-abi.js";

/** `() -> f64`: 32 random bits as a whole number that is not negative. Without a host it is NaN. */
export const HOST_RANDOM = "js.object.host-random";
/** The IR path lowers a call of this name as {@link HOST_RANDOM}. */
export const RANDOM_CALL = `${VALUE_BRIDGE_PREFIX}random_bits`;

/**
 * The capability `randomness@1` as an embedder provides it: the signature of {@link HOST_RANDOM}. It may not call the
 * program: on linear memory its objects could move (#9441).
 */
export const EMBEDDER_RANDOM = {
  capabilityId: "randomness",
  providerId: "embedder",
  module: "env",
  name: "__random_bits",
} as const;
