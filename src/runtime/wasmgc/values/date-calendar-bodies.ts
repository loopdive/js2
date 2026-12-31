// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";

interface CalendarDefinition {
  readonly locals: LocalDef[];
  readonly body: NeutralInstr[];
}

// ─── Packed civil-date decode (negative-year safe) ──────────────────────────
//
// `__date_civil_from_days` returns `packed = year*10000 + month*100 + day`
// with month ∈ [1,12], day ∈ [1,31] (so the low four digits `month*100+day`
// are always in [101, 1231], i.e. strictly positive). For years < 0 the whole
// packed value is negative, and Wasm's `i64.div_s` / `i64.rem_s` truncate
// toward zero — which corrupts the low digits (e.g. packed=-9899 for year -1
// gives `-9899/10000 = 0` and `-9899%100 = -99`). Spec years run from about
// -271821 to 275760 (§21.4.1.1), so negative years are reachable.
//
// The decode therefore floors: `year = floor(packed/10000)` and
// `mmdd = packed - year*10000` (guaranteed in [101, 1231]); `month = mmdd/100`,
// `day = mmdd%100`. These emitters produce that decode given `packed` already
// on the stack (consumed) and write the requested field. They assume the value
// is `__date_civil_from_days`'s output so `mmdd` is non-negative.

/** Howard Hinnant days_from_civil on integral year, 1-based month, and day. */
export function buildDateDaysFromCivil(): CalendarDefinition {
  const body: NeutralInstr[] = [];

  // y -= (m <= 2) ? 1 : 0
  body.push(
    { op: "local.get", index: 0 }, // y
    { op: "local.get", index: 1 }, // m
    { op: "i64.const", value: 2n },
    { op: "i64.le_s" },
    { op: "i64.extend_i32_s" },
    { op: "i64.sub" },
    { op: "local.set", index: 0 }, // y adjusted
  );

  // era = (y >= 0 ? y : y - 399) / 400
  body.push(
    { op: "local.get", index: 0 },
    { op: "i64.const", value: 0n },
    { op: "i64.ge_s" },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i64" } },
      then: [{ op: "local.get", index: 0 }],
      else: [{ op: "local.get", index: 0 }, { op: "i64.const", value: 399n }, { op: "i64.sub" }],
    },
    { op: "i64.const", value: 400n },
    { op: "i64.div_s" },
    { op: "local.set", index: 3 }, // era
  );

  // yoe = y - era * 400
  body.push(
    { op: "local.get", index: 0 },
    { op: "local.get", index: 3 },
    { op: "i64.const", value: 400n },
    { op: "i64.mul" },
    { op: "i64.sub" },
    { op: "local.set", index: 4 }, // yoe
  );

  // doy = (153 * (m > 2 ? m - 3 : m + 9) + 2) / 5 + d - 1
  body.push(
    { op: "i64.const", value: 153n },
    { op: "local.get", index: 1 }, // m
    { op: "i64.const", value: 2n },
    { op: "i64.gt_s" },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i64" } },
      then: [{ op: "local.get", index: 1 }, { op: "i64.const", value: 3n }, { op: "i64.sub" }],
      else: [{ op: "local.get", index: 1 }, { op: "i64.const", value: 9n }, { op: "i64.add" }],
    },
    { op: "i64.mul" },
    { op: "i64.const", value: 2n },
    { op: "i64.add" },
    { op: "i64.const", value: 5n },
    { op: "i64.div_s" },
    { op: "local.get", index: 2 }, // d
    { op: "i64.add" },
    { op: "i64.const", value: 1n },
    { op: "i64.sub" },
    { op: "local.set", index: 5 }, // doy
  );

  // doe = yoe * 365 + yoe/4 - yoe/100 + doy
  body.push(
    { op: "local.get", index: 4 }, // yoe
    { op: "i64.const", value: 365n },
    { op: "i64.mul" },
    { op: "local.get", index: 4 },
    { op: "i64.const", value: 4n },
    { op: "i64.div_s" },
    { op: "i64.add" },
    { op: "local.get", index: 4 },
    { op: "i64.const", value: 100n },
    { op: "i64.div_s" },
    { op: "i64.sub" },
    { op: "local.get", index: 5 },
    { op: "i64.add" },
    { op: "local.set", index: 6 }, // doe
  );

  // return era * 146097 + doe - 719468
  body.push(
    { op: "local.get", index: 3 }, // era
    { op: "i64.const", value: 146097n },
    { op: "i64.mul" },
    { op: "local.get", index: 6 }, // doe
    { op: "i64.add" },
    { op: "i64.const", value: 719468n },
    { op: "i64.sub" },
  );

  return {
    locals: [
      // 3: era, 4: yoe, 5: doy, 6: doe
      { name: "$era", type: { kind: "i64" } },
      { name: "$yoe", type: { kind: "i64" } },
      { name: "$doy", type: { kind: "i64" } },
      { name: "$doe", type: { kind: "i64" } },
    ],
    body,
  };
}
