// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9314) How a whole string crosses to or from the module's embedder at once.
 *
 * - With linear memory the embedder itself reads and writes the code units: the module exports its memory as
 *   `TEXT_MEMORY`. `text_create(length)` answers the address of a new string's units, and `text_address()` that of the
 *   units of the string that `text_open` opened. It is valid until the next call. They are UTF-16, little-endian.
 *   All of it happens between `VALUES_BEGIN` and `VALUES_END`.
 * - With `jsStringBuiltins` the JS boundary takes and returns externref. A private mailbox holds one
 *   string between a JS boundary entry and its copy. The engine copies UTF-16 to/from a module array
 *   on WasmGC or a temporary adapter array on linear memory. Older binaries exported that mailbox.
 */
import { VALUE_BRIDGE_PREFIX } from "./value-bridge-abi.js";

/** The runtime functions `(string) -> ()`: fill a string that has the length of the one in the mailbox, or put a string there. */
export const TEXT_FROM_MAILBOX = "js.object.text-from-mailbox";
export const TEXT_TO_MAILBOX = "js.object.text-to-mailbox";

/** The runtime function `(string) -> address`, with linear memory. */
export const TEXT_ADDRESS = "js.object.text-address";
/** The part of it that knows where a string's units lie: `(units, start) -> address`. */
export const UNITS_ADDRESS = "units-address";
/** The IR path lowers a call of this name as `TEXT_ADDRESS`. */
export const ADDRESS_CALL = `${VALUE_BRIDGE_PREFIX}address_of_text`;
/** The memory's name behind `VALUE_BRIDGE_PREFIX`. */
export const TEXT_MEMORY = "memory";
export const TEXT_MEMORY_EXPORT = VALUE_BRIDGE_PREFIX + TEXT_MEMORY;

/** The IR path lowers calls of these names as the two that use the mailbox. */
export const MAILBOX_CALLS = {
  receive: `${VALUE_BRIDGE_PREFIX}receive_text`,
  send: `${VALUE_BRIDGE_PREFIX}send_text`,
} as const;

/** The parts of the two that touch the mailbox: `(units) -> ()` and `(units, start, end) -> ()`. */
export const FILL_UNITS = "fill-units";
export const SEND_UNITS = "send-units";

/** The mailbox name behind `VALUE_BRIDGE_PREFIX`. */
export const MAILBOX = "mailbox";

/** Private numeric entries. The embedder replaces them with their externref signatures after lowering. */
export const JS_ARGUMENT = VALUE_BRIDGE_PREFIX + "js_arg_";
export const JS_SCALAR = VALUE_BRIDGE_PREFIX + "js_scalar_";

export const JS_STRING_MODULE = "wasm:js-string";
export const JS_STRING_COPIES = { fill: "intoCharCodeArray", send: "fromCharCodeArray" } as const;
