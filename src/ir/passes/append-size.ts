// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { NATIVE_STRING_MAX_LENGTH, STRING_TOO_LONG } from "../../shared/contracts/longest-string.js";
import { rangeError } from "../program/dynamic-realm-calls.js";
import { CARRIER, STRING, booleanOf } from "../program/dynamic-value-types.js";
import type { AllocSiteRegistry } from "../alloc-registry.js";
import type { IrInstr, IrValueId, IrInstrStringConcat } from "../nodes.js";
import { F64, type NewValues } from "./new-values.js";
import { retireAllocsIn } from "./alloc-discipline.js";

/** An append can throw before the next value is produced, even if nobody reads a character. */
function checkLength(size: IrValueId, fresh: NewValues, registry: AllocSiteRegistry, siteOf: IrInstr, out: IrInstr[]) {
  const limit = fresh.constantNumber(NATIVE_STRING_MAX_LENGTH, siteOf, out);
  const cond = fresh.next();
  const then = rangeError(
    {
      fresh: () => fresh.next(),
      carrier: CARRIER,
      text: (value, result, message) => ({
        kind: "string.const",
        value,
        result,
        message,
        resultType: STRING,
        alloc: registry.fresh("string", STRING),
      }),
    },
    STRING_TOO_LONG,
  );
  out.push(booleanOf("f64.lt", limit, size, cond), {
    kind: "if.stmt",
    cond,
    then,
    else: [],
    rare: "then",
    site: siteOf.site,
    result: null,
    resultType: null,
  });
}

/** Retire only the copied allocation. The original operands have already been evaluated. */
export function appendSize(
  i: IrInstrStringConcat,
  lhs: IrValueId,
  result: IrValueId,
  fresh: NewValues,
  registry: AllocSiteRegistry,
  out: IrInstr[],
) {
  retireAllocsIn(i, registry);
  const rhs = fresh.next();
  out.push(
    { kind: "string.len", value: i.rhs, result: rhs, resultType: F64, site: i.site },
    { kind: "binary", op: "f64.add", lhs, rhs, result, resultType: F64, site: i.site },
  );
  checkLength(result, fresh, registry, i, out);
  return rhs;
}
