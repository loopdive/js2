// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9314) How a whole string crosses to or from JavaScript in one call: it waits in the exported global `MAILBOX`, and
 * the engine's `wasm:js-string` functions copy it into or out of the module's own array of code units.
 */
import { VALUE_BRIDGE_PREFIX } from "./value-bridge-abi.js";

/** The runtime functions `(string) -> ()`: fill a string that has the mailbox's length, or put a string there. */
export const TEXT_FROM_MAILBOX = "js.object.text-from-mailbox";
export const TEXT_TO_MAILBOX = "js.object.text-to-mailbox";

/** The IR path lowers calls of these names as the two. */
export const MAILBOX_CALLS = {
  receive: `${VALUE_BRIDGE_PREFIX}receive_text`,
  send: `${VALUE_BRIDGE_PREFIX}send_text`,
} as const;

/** The parts of the two that touch the mailbox: `(units) -> ()` and `(units, start, end) -> ()`. */
export const FILL_UNITS = "fill-units";
export const SEND_UNITS = "send-units";

/** The global's name behind `VALUE_BRIDGE_PREFIX`. */
export const MAILBOX = "mailbox";

export const JS_STRING_MODULE = "wasm:js-string";
export const JS_STRING_COPIES = { fill: "intoCharCodeArray", send: "fromCharCodeArray" } as const;
