// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  buildFlatStringUnitDefinition,
  buildStringCharCodeAtDefinition,
  buildStringIsFlatDefinition,
} from "../../../runtime/wasmgc/values/string-char-code-at-body.js";
import { buildStringIndexOfUnitDefinition } from "../../../runtime/wasmgc/values/string-index-of-body.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import { stringLayout } from "./native-builtin-function-requests.js";
import type { PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";
import type {
  DeclaredSignature,
  NativeSourceObjectDependencies,
  NativeSourceObjectRow,
} from "./native-source-objects.js";

const I32 = { kind: "i32" } as const;
const F64 = { kind: "f64" } as const;

const stringType = ({ kernel }: NativeSourceObjectDependencies, tx: PhysicalModuleReservations): ValType => ({
  kind: "ref",
  typeIdx: stringLayout(tx, kernel).anyStrTypeIdx,
});

/** A function of a native string, flat or joined, and of `rest`. The result is `result`, or a string. */
const ofString =
  (rest: readonly ValType[], result?: ValType): DeclaredSignature =>
  (dependencies, tx) => {
    const string = stringType(dependencies, tx);
    return { params: [string, ...rest], results: [result ?? string] };
  };

/** (#10985) The text of one unit. */
export const TEXT_OF_UNIT: DeclaredSignature = (dependencies, tx) => ({
  params: [I32],
  results: [stringType(dependencies, tx)],
});

/** (#9133) The unit of a string at an index, in one call and in the parts that a loop reads it with. */
export const STRING_UNIT_ROWS = {
  "js.object.string-index-of-unit": {
    signature: ofString([I32], I32),
    body: ({ kernel, flatten }, tx) =>
      buildStringIndexOfUnitDefinition(stringLayout(tx, kernel), flatten.flatten.handle),
  },
  "js.object.string-char-code-at": {
    signature: ofString([I32], F64),
    body: ({ kernel, flatten }, tx) =>
      buildStringCharCodeAtDefinition(stringLayout(tx, kernel), flatten.flatten.handle),
  },
  "js.object.string-is-flat": {
    signature: ofString([], I32),
    body: ({ kernel }, tx) => buildStringIsFlatDefinition(stringLayout(tx, kernel)),
  },
  "js.object.string-flatten": {
    signature: ofString([]),
    body: ({ flatten }) => ({
      locals: [],
      body: [
        { op: "local.get", index: 0 },
        { op: "call", funcIdx: flatten.flatten.handle },
      ],
    }),
  },
  "js.object.flat-string-unit": {
    signature: ofString([I32], I32),
    body: ({ kernel }, tx) => buildFlatStringUnitDefinition(stringLayout(tx, kernel)),
  },
} satisfies Record<string, NativeSourceObjectRow>;
