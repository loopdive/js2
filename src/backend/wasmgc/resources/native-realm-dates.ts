// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8297) The rows of the realm's Date contracts ({@link DATE_ROWS}): a Date object's creation and its time value
 * (`realm-date-bodies.ts`), and the algorithms over a time value. Date.UTC and the field getters
 * (`src/stdlib/date/calendar.ts`) and the texts of a time (`src/stdlib/date/text.ts`) are library
 * functions; the time value Date.parse reads from a string is a body (`date-parse-body.ts`).
 */
import { DATE_PROTOTYPE_ID } from "../../../runtime/contracts/native-realm-catalog.js";
import { buildDateDaysFromCivil } from "../../../runtime/wasmgc/values/date-calendar-bodies.js";
import { buildDateParse } from "../../../runtime/wasmgc/values/date-parse-body.js";
import {
  createRealmDate,
  readRealmDateTime,
  writeRealmDateTime,
} from "../../../runtime/wasmgc/values/realm-date-bodies.js";
import type { DateContract } from "../../../shared/contracts/date-components.js";
import { DATE_COMPONENT, DATE_UTC } from "../../../stdlib/date/calendar.js";
import { DATE_ISO_TEXT, DATE_LOCALE_TEXT, DATE_PART_TEXT, DATE_TEXT } from "../../../stdlib/date/text.js";
import { I32, type LibraryFunction } from "../../../stdlib/library-function.js";
import type { PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";
import { stringLayout } from "./native-builtin-function-requests.js";
import { heldPrototype, nativeBuiltinFunctionOperands } from "./native-builtin-functions.js";
import { libraryHelper, libraryRow } from "./native-library-rows.js";
import { firstSlot } from "./native-slot-carriers.js";
import type {
  NativeSourceObjectDependencies,
  NativeSourceObjectOwnHelper,
  NativeSourceObjectRow,
} from "./native-source-objects.js";

const EXT = { kind: "externref" } as const;
const I64 = { kind: "i64" } as const;
const F64 = { kind: "f64" } as const;
const INVALID_DATE = "Invalid Date";

function carrier({ date }: NativeSourceObjectDependencies, tx: PhysicalModuleReservations): number {
  if (!date) throw new Error("native realm dates: missing Date storage");
  return tx.physicalIndex(date);
}

const DAYS_FROM_CIVIL: NativeSourceObjectOwnHelper = {
  name: "days-from-civil",
  signature: { params: [I64, I64, I64], results: [I64] },
  body: () => buildDateDaysFromCivil(),
};

/** The row of the text `fn` makes of a time value, its first operand; an invalid one's is "Invalid Date". */
const textRow = (fn: LibraryFunction): NativeSourceObjectRow => ({
  signature: { params: [F64, ...fn.params.slice(1).map(() => I32)], results: [EXT] },
  literals: [INVALID_DATE],
  own: [libraryHelper(fn)],
  body: ({ kernel }, tx, _helpers, [text]) => ({
    locals: [],
    body: [
      { op: "local.get", index: 0 },
      { op: "local.get", index: 0 },
      { op: "f64.ne" },
      {
        op: "if",
        blockType: { kind: "val", type: EXT },
        then: nativeBuiltinFunctionOperands(tx, kernel).text(INVALID_DATE),
        else: [...fn.params.map((_, index) => ({ op: "local.get", index }) as const), { op: "call", funcIdx: text! }],
      },
    ],
  }),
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
  "js.object.date-to-string": textRow(DATE_TEXT),
  "js.object.date-part-text": textRow(DATE_PART_TEXT),
  "js.object.date-locale-text": textRow(DATE_LOCALE_TEXT),
  "js.object.date-iso-string": libraryRow(DATE_ISO_TEXT),
  "js.object.date-parse": {
    signature: { params: [EXT], results: [F64] },
    own: [DAYS_FROM_CIVIL],
    body: (dependencies, tx, _helpers, [daysFromCivil]) =>
      buildDateParse(stringLayout(tx, dependencies.kernel), dependencies.flatten.flatten.handle, daysFromCivil!),
  },
};
