// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7731) The module's BigInt carrier type indices, in the shape the runtime body builders take. A leaf with type-only
 * imports, so a codegen file that needs the indices does not import `bigint-wide.ts` and join its import cycle.
 */
import type { BigIntCarrierTypes } from "../../runtime/wasmgc/values/bigint-carrier-body.js";
import type { CodegenContext } from "../context/types.js";

/** The narrow, limbs and wide carrier types, or undefined when the module has no wide form. */
export function wideTypes(ctx: CodegenContext): BigIntCarrierTypes | undefined {
  const wide = ctx.nativeBigIntWideTypeIdx;
  const limbs = ctx.nativeBigIntLimbsTypeIdx;
  if (wide === undefined || limbs === undefined || ctx.nativeBigIntTypeIdx < 0) return undefined;
  return { wide, limbs, narrow: ctx.nativeBigIntTypeIdx };
}
