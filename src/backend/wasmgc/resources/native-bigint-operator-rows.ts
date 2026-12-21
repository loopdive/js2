// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8349) The source objects' rows of BigInt arithmetic and ordering ({@link BIGINT_OPERATOR_ROWS}) over the realm's
 * carriers: `bigint-arithmetic-bodies.ts` and `bigint-comparison-bodies.ts`.
 */
import { buildBigIntArithmeticDefinition } from "../../../runtime/wasmgc/values/bigint-arithmetic-bodies.js";
import {
  buildBigIntCarrierCompareDefinition,
  type BigIntCarrierTypes,
} from "../../../runtime/wasmgc/values/bigint-carrier-body.js";
import {
  buildBigIntCompareDefinition,
  buildBigIntCompareNumberDefinition,
} from "../../../runtime/wasmgc/values/bigint-comparison-bodies.js";
import type { FuncHandle } from "../../../wasm/model/instructions.js";
import type { PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";
import type { NativeBigIntReservations } from "./native-bigint.js";

const EXT = { kind: "externref" } as const;
const F64 = { kind: "f64" } as const;

/** What the BigInt rows read of the source objects' dependencies. */
export interface BigIntDependencies {
  readonly bigints: NativeBigIntReservations;
}

/** (#7732) The realm's BigInt carrier types. */
export const bigIntCarriers = ({ type, wide, limbs }: NativeBigIntReservations): BigIntCarrierTypes => ({
  narrow: type.typeIndex,
  wide: wide.typeIndex,
  limbs: limbs.typeIndex,
});

/** The rows of `js.object.bigint-arithmetic` and `js.object.bigint-compare*`. */
export const BIGINT_OPERATOR_ROWS = {
  "js.object.bigint-arithmetic": {
    signature: { params: [EXT, EXT, F64], results: [EXT] },
    body: ({ bigints }: BigIntDependencies) => buildBigIntArithmeticDefinition(bigIntCarriers(bigints)),
  },
  "js.object.bigint-compare": {
    signature: { params: [EXT, EXT], results: [F64] },
    own: [
      {
        name: "bigint-order",
        signature: { params: [{ kind: "anyref" }, { kind: "anyref" }], results: [{ kind: "i32" }] },
        body: ({ bigints }: BigIntDependencies) => buildBigIntCarrierCompareDefinition(bigIntCarriers(bigints)),
      },
    ],
    body: (
      _dependencies: BigIntDependencies,
      _tx: PhysicalModuleReservations,
      _helpers: unknown,
      [order]: readonly FuncHandle[],
    ) => buildBigIntCompareDefinition(order!),
  },
  "js.object.bigint-compare-number": {
    signature: { params: [EXT, F64], results: [F64] },
    body: ({ bigints }: BigIntDependencies) => buildBigIntCompareNumberDefinition(bigIntCarriers(bigints)),
  },
} as const;
