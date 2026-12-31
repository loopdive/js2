// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#4462) Backend-neutral callable intents for the two host surfaces that a
 * host-free target (standalone / WASI / native strings) can service WITHOUT a
 * JS host — plus the one shape predicate both sides of the console claim
 * boundary consult.
 *
 * Why a contract module rather than a direct import of the codegen helper: the
 * IR front-end names a *semantic* callable and the resolver picks the lane's
 * provider (`resolveAndObserveCallableProvider` in `legacy/ir-bridge/integration.ts`), exactly
 * as `IR_STRING_CHAR_CODE_AT_FN` & co. do in `ir/string-runtime.ts`. `from-ast`
 * therefore never learns whether the module has native strings, a host import,
 * or neither.
 */
import { CONSOLE_METHOD_NAMES as IR_CONSOLE_METHODS } from "../../shared/contracts/console-output.js";

/**
 * Host-free `Number::toString` **in the IR string carrier**. Distinct from the
 * `env.number_toString` host import: that one returns a JS string as an
 * externref, this one returns the `(ref $AnyString)` that `resolveString()`
 * yields in every native-string lane. Provider: the `ensureIrNativeNumberToString`
 * adapter (`codegen/number-format-native.ts`).
 */
export const IR_NUMBER_TO_STRING_NATIVE_FN = "__ir_number_to_string_native";

/**
 * Native stdout append takes the logical string carrier and returns nothing.
 * Standalone uses the in-module rope and its readout exports; WASI uses the
 * existing UTF-8 fd_write provider. Neither needs an env/JavaScript import.
 */
export {
  IR_CONSOLE_SINK_APPEND_FN,
  IR_CONSOLE_STDERR_APPEND_FN,
  IR_CONSOLE_FORMAT_VALUE_FN,
} from "../../shared/contracts/console-output.js";

/**
 * The console methods the IR lowers. Identical in both lanes: the host lane
 * resolves `console_<m>_<variant>` imports, the host-free lane renders the
 * argument and appends it to the sink. `console.log`-family only — anything
 * else (`table`, `group`, `time`, …) has no lowering in either lane.
 */
export { IR_CONSOLE_METHODS };
