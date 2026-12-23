// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#2164, #8713) The Date Time String Format of `Date.prototype.toISOString` (§21.4.1.32), `YYYY-MM-DDTHH:mm:ss.sssZ`
 * with a signed six-digit year outside 0 to 9999: the realm's `js.object.date-iso-string` over fields the getters'
 * `js.object.date-component` reads, and the legacy `__date_iso_string` over the fields it decodes itself.
 */
import type { Instr, LocalDef } from "../../../wasm/model/instructions.js";
import { DATE_COMPONENTS, type DateComponent } from "../../../shared/contracts/date-components.js";
import { DATE_UTC_DEFAULTS } from "../../../shared/contracts/date-utc.js";
import {
  i32Const,
  i32Local,
  ifEmpty,
  increment,
  inRangeInstrs,
  localGet,
  localSet,
  localSlotTable,
} from "./emit-idioms.js";
import { C_ZERO } from "./string-number-grammar.js";
import type { NativeStringLayout } from "./string-layouts.js";

type IsoLayout = Pick<NativeStringLayout, "nativeStrTypeIdx" | "nativeStrDataTypeIdx">;
type IsoField = Exclude<DateComponent, "day" | "timezoneOffset">;

/** The length of the longest text, the one with a six-digit year. */
const LONGEST = "+YYYYYY-MM-DDTHH:mm:ss.sssZ".length;
/** The fields after the year: what precedes each, and its digits. */
const FIELDS: readonly (readonly [separator: string, field: IsoField, digits: number])[] = [
  ["-", "month", 2],
  ["-", "date", 2],
  ["T", "hours", 2],
  [":", "minutes", 2],
  [":", "seconds", 2],
  [".", "milliseconds", 3],
];

/** The locals {@link isoDateText} writes with, from local `base` on. */
export const isoTextLocals = ({ nativeStrDataTypeIdx }: IsoLayout, base: number) =>
  localSlotTable(base, {
    out: { name: "out", type: { kind: "ref", typeIdx: nativeStrDataTypeIdx } },
    n: i32Local("n"),
    value: i32Local("value"),
  });

/** The text of `fields`, each an i32 (the month from 1), as a `$NativeString`. */
export function isoDateText(
  { nativeStrTypeIdx, nativeStrDataTypeIdx }: IsoLayout,
  { out, n, value }: ReturnType<typeof isoTextLocals>["at"],
  fields: Readonly<Record<IsoField, readonly Instr[]>>,
): Instr[] {
  const put = (unit: readonly Instr[]): Instr[] => [
    localGet(out),
    localGet(n),
    ...unit,
    { op: "array.set", typeIdx: nativeStrDataTypeIdx },
    ...increment(n),
  ];
  const char = (text: string) => put([i32Const(text.charCodeAt(0))]);
  /** The last `count` digits of the local `value`. */
  const digits = (count: number): Instr[] =>
    Array.from({ length: count }, (_, index) =>
      put([
        localGet(value),
        i32Const(10 ** (count - 1 - index)),
        { op: "i32.div_u" },
        i32Const(10),
        { op: "i32.rem_u" },
        i32Const(C_ZERO),
        { op: "i32.add" },
      ]),
    ).flat();
  const negated: Instr[] = [i32Const(0), localGet(value), { op: "i32.sub" }, localSet(value)];
  const signed: Instr[] = [
    localGet(value),
    i32Const(0),
    { op: "i32.lt_s" },
    ifEmpty([...char("-"), ...negated], char("+")),
    ...digits(6),
  ];
  return [
    i32Const(LONGEST),
    { op: "array.new_default", typeIdx: nativeStrDataTypeIdx },
    localSet(out),
    i32Const(0),
    localSet(n),
    ...fields.year,
    localSet(value),
    ...inRangeInstrs([localGet(value)], 0, 9999),
    ifEmpty(digits(4), signed),
    ...FIELDS.flatMap(([separator, field, count]) => [
      ...char(separator),
      ...fields[field],
      localSet(value),
      ...digits(count),
    ]),
    ...char("Z"),
    localGet(n),
    i32Const(0),
    localGet(out),
    { op: "struct.new", typeIdx: nativeStrTypeIdx },
  ];
}

/** `(year, month, …, milliseconds) -> externref`: the text of a valid time's fields, Numbers in `Date.UTC`'s order. */
export function buildDateIsoString(layout: IsoLayout): { readonly locals: LocalDef[]; readonly body: Instr[] } {
  const { at, locals } = isoTextLocals(layout, DATE_UTC_DEFAULTS.length);
  const field = (name: IsoField): Instr[] => [
    localGet(DATE_COMPONENTS.indexOf(name)),
    { op: "i32.trunc_f64_s" },
    ...(name === "month" ? [i32Const(1), { op: "i32.add" } as Instr] : []),
  ];
  const fields = {
    year: field("year"),
    month: field("month"),
    date: field("date"),
    hours: field("hours"),
    minutes: field("minutes"),
    seconds: field("seconds"),
    milliseconds: field("milliseconds"),
  };
  return { locals, body: [...isoDateText(layout, at, fields), { op: "extern.convert_any" }] };
}
