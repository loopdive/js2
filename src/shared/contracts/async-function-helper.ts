// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8333) The front end's start of an async function on the Prepared lane (`async/generator-closures.ts`), expanded by
 * the Prepared legalization (`dynamic-async-functions.ts`): `IR_DYN_ASYNC_START(coroutine)` answers the function's
 * promise and runs its body, a suspended generator frame, up to its first `await`.
 */
export const IR_DYN_ASYNC_START = "__ir_dyn_async_start";
