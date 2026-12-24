// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8297) The rows of the realm's Date contracts ({@link DATE_ROWS}): a Date object's creation and its time value
 * (`realm-date-bodies.ts`), and the algorithms over a time value. Date.UTC and the field getters are library functions
 * (`src/stdlib/date/calendar.ts`). The rest are bodies: Date.prototype.toString's string (`date-format-body.ts`),
 * (#8713) toISOString's (`date-iso-body.ts`) and the time value Date.parse reads from a string
 * (`date-parse-body.ts`).
 */
import { DATE_PROTOTYPE_ID } from "../../../runtime/contracts/native-realm-catalog.js";
import { buildDateDaysFromCivil } from "../../../runtime/wasmgc/values/date-calendar-bodies.js";
import {
  DATE_FORMAT_TO_STRING,
  buildDateFormatString,
  buildDateText,
} from "../../../runtime/wasmgc/values/date-format-body.js";
import { buildDateIsoString } from "../../../runtime/wasmgc/values/date-iso-body.js";
import { buildDateParse } from "../../../runtime/wasmgc/values/date-parse-body.js";
import {
  createRealmDate,
  readRealmDateTime,
  writeRealmDateTime,
} from "../../../runtime/wasmgc/values/realm-date-bodies.js";
import type { DateContract } from "../../../shared/contracts/date-components.js";
import { DATE_UTC_DEFAULTS } from "../../../shared/contracts/date-utc.js";
import { CIVIL_FIELD, DATE_COMPONENT, DATE_UTC, PACKED_CIVIL } from "../../../stdlib/date/calendar.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";
import { nativeBuiltinFunctionRequestDependencies } from "./native-builtin-function-requests.js";
import { heldPrototype, nativeBuiltinFunctionOperands } from "./native-builtin-functions.js";
import { libraryHelper, libraryRow } from "./native-library-rows.js";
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

const DAYS_FROM_CIVIL: NativeSourceObjectOwnHelper = {
  name: "days-from-civil",
  signature: { params: [I64, I64, I64], results: [I64] },
  body: () => buildDateDaysFromCivil(),
};
const DATE_FORMAT: NativeSourceObjectOwnHelper = {
  name: "date-format",
  signature: { params: [I64, I32], results: [ANY] },
  needs: [libraryHelper(CIVIL_FIELD)],
  body: (dependencies, tx, [civilField]) =>
    buildDateFormatString(strings(dependencies, tx), [
      { op: "f64.convert_i64_s" },
      { op: "i32.const", value: PACKED_CIVIL },
      { op: "call", funcIdx: civilField! },
      { op: "i64.trunc_f64_s" },
    ]),
};

/** A text of the time value in param 0, in the format's mode that `mode` leaves; `literals` holds an invalid one's. */
const dateTextRow = (params: readonly ValType[], mode: NeutralInstr): NativeSourceObjectRow => ({
  signature: { params, results: [EXT] },
  literals: [INVALID_DATE],
  own: [DATE_FORMAT],
  body: ({ kernel }, tx, _helpers, [format]) =>
    buildDateText(format!, mode, nativeBuiltinFunctionOperands(tx, kernel).text(INVALID_DATE)),
});

/** The row of each Date contract. */
export const DATE_ROWS: Readonly<Record<DateContract, NativeSourceObjectRow>> = {
  "js.object.create-date": {
    signature: { params: [F64], results: [EXT] },
    body: (dependencies, tx) => {
      const d = nativeBuiltinFunctionOperands(tx, dependencies.kernel);
      const prototype = heldPrototype(d.objects, DATE_PROTOTYPE_ID);
      return { locals: [], body: createRealmDate(carrier(dependencies, tx), d, prototype, d.initializer) };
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
  "js.object.date-utc": libraryRow(DATE_UTC),
  "js.object.date-component": libraryRow(DATE_COMPONENT),
  "js.object.date-to-string": dateTextRow([F64], { op: "i32.const", value: DATE_FORMAT_TO_STRING }),
  "js.object.date-format": dateTextRow([F64, I32], { op: "local.get", index: 1 }),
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
