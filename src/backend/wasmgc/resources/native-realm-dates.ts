// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8297) The rows of the realm's Date contracts ({@link DATE_ROWS}): a Date object's creation and its time value
 * (`realm-date-bodies.ts`), and the algorithms over a time value, which share the calendar conversions of
 * `date-calendar-bodies.ts`: Date.UTC, the field getters (`date-component-body.ts`), Date.prototype.toString's string
 * (`date-format-body.ts`), (#8713) toISOString's (`date-iso-body.ts`) and the time value Date.parse reads from a string (`date-parse-body.ts`).
 */
import { DATE_PROTOTYPE_ID } from "../../../runtime/contracts/native-realm-catalog.js";
import {
  buildDateCivilFromDays,
  buildDateDaysFromCivil,
  buildDateUTC,
} from "../../../runtime/wasmgc/values/date-calendar-bodies.js";
import { buildDateComponent } from "../../../runtime/wasmgc/values/date-component-body.js";
import { buildDateFormatString, buildDateToString } from "../../../runtime/wasmgc/values/date-format-body.js";
import { buildDateIsoString } from "../../../runtime/wasmgc/values/date-iso-body.js";
import { buildDateParse } from "../../../runtime/wasmgc/values/date-parse-body.js";
import {
  createRealmDate,
  readRealmDateTime,
  writeRealmDateTime,
} from "../../../runtime/wasmgc/values/realm-date-bodies.js";
import type { DateContract } from "../../../shared/contracts/date-components.js";
import { DATE_UTC_DEFAULTS } from "../../../shared/contracts/date-utc.js";
import type { PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";
import { nativeBuiltinFunctionRequestDependencies } from "./native-builtin-function-requests.js";
import { nativeBuiltinFunctionOperands } from "./native-builtin-functions.js";
import { firstSlot } from "./native-slot-carriers.js";
import type {
  NativeSourceObjectDependencies,
  NativeSourceObjectOwnHelper,
  NativeSourceObjectRow,
} from "./native-source-objects.js";

const EXT = { kind: "externref" } as const;
const I32 = { kind: "i32" } as const;
const I64 = { kind: "i64" } as const;
const F64 = { kind: "f64" } as const;
const ANY = { kind: "anyref" } as const;
const INVALID_DATE = "Invalid Date";

function carrier({ date }: NativeSourceObjectDependencies, tx: PhysicalModuleReservations): number {
  if (!date) throw new Error("native realm dates: missing Date storage");
  return tx.physicalIndex(date);
}
const strings = ({ kernel }: NativeSourceObjectDependencies, tx: PhysicalModuleReservations) =>
  nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings.layout;

/** The calendar conversions the rows share, and the formatter, which needs the second. */
const DAYS_FROM_CIVIL: NativeSourceObjectOwnHelper = {
  name: "days-from-civil",
  signature: { params: [I64, I64, I64], results: [I64] },
  body: () => buildDateDaysFromCivil(),
};
const CIVIL_FROM_DAYS: NativeSourceObjectOwnHelper = {
  name: "civil-from-days",
  signature: { params: [I64], results: [I64] },
  body: () => buildDateCivilFromDays(),
};
const DATE_FORMAT: NativeSourceObjectOwnHelper = {
  name: "date-format",
  signature: { params: [I64, I32], results: [ANY] },
  needs: [CIVIL_FROM_DAYS],
  body: (dependencies, tx, [civilFromDays]) => buildDateFormatString(strings(dependencies, tx), civilFromDays!),
};

/** The row of each Date contract. */
export const DATE_ROWS: Readonly<Record<DateContract, NativeSourceObjectRow>> = {
  "js.object.create-date": {
    signature: { params: [F64], results: [EXT] },
    body: (dependencies, tx) => {
      const d = nativeBuiltinFunctionOperands(tx, dependencies.kernel);
      const prototype = d.objects.find(({ id }) => id === DATE_PROTOTYPE_ID);
      if (!prototype) throw new Error("native realm dates: missing Date.prototype");
      const { object, propMap } = dependencies.layouts;
      return {
        locals: [],
        body: createRealmDate(
          carrier(dependencies, tx),
          object.typeIndex,
          propMap.typeIndex,
          prototype.global,
          d.initializer,
        ),
      };
    },
  },
  "js.object.date-time": {
    signature: { params: [EXT], results: [F64] },
    body: (dependencies, tx) => readRealmDateTime(carrier(dependencies, tx), firstSlot(dependencies.layouts.object)),
  },
  "js.object.set-date-time": {
    signature: { params: [EXT, F64], results: [F64] },
    body: (dependencies, tx) => writeRealmDateTime(carrier(dependencies, tx), firstSlot(dependencies.layouts.object)),
  },
  "js.object.date-utc": {
    signature: { params: [...DATE_UTC_DEFAULTS.map(() => F64), I32], results: [F64] },
    own: [DAYS_FROM_CIVIL],
    body: (_dependencies, _tx, _helpers, [daysFromCivil]) => buildDateUTC(daysFromCivil!),
  },
  "js.object.date-component": {
    signature: { params: [F64, I32], results: [F64] },
    own: [CIVIL_FROM_DAYS],
    body: (_dependencies, _tx, _helpers, [civilFromDays]) => buildDateComponent(civilFromDays!),
  },
  "js.object.date-to-string": {
    signature: { params: [F64], results: [EXT] },
    literals: [INVALID_DATE],
    own: [DATE_FORMAT],
    body: ({ kernel }, tx, _helpers, [format]) =>
      buildDateToString(format!, nativeBuiltinFunctionOperands(tx, kernel).text(INVALID_DATE)),
  },
  "js.object.date-iso-string": {
    signature: { params: DATE_UTC_DEFAULTS.map(() => F64), results: [EXT] },
    body: (dependencies, tx) => buildDateIsoString(strings(dependencies, tx)),
  },
  "js.object.date-parse": {
    signature: { params: [EXT], results: [F64] },
    own: [DAYS_FROM_CIVIL],
    body: (dependencies, tx, _helpers, [daysFromCivil]) =>
      buildDateParse(strings(dependencies, tx), dependencies.flatten.flatten.handle, daysFromCivil!),
  },
};
