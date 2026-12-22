// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8349) The source objects' rows of BigInt arithmetic and ordering ({@link BIGINT_OPERATOR_ROWS}) over the realm's
 * carriers: `bigint-arithmetic-bodies.ts` with (#8377) `bigint-division-bodies.ts` and `bigint-bit-bodies.ts`, and
 * `bigint-comparison-bodies.ts`.
 */
import { buildBigIntArithmeticDefinition } from "../../../runtime/wasmgc/values/bigint-arithmetic-bodies.js";
import {
  buildBigIntBitwiseDefinition,
  buildBigIntShiftDefinition,
} from "../../../runtime/wasmgc/values/bigint-bit-bodies.js";
import {
  buildBigIntCarrierCompareDefinition,
  type BigIntCarrierTypes,
} from "../../../runtime/wasmgc/values/bigint-carrier-body.js";
import {
  buildBigIntPowerDefinition,
  buildBigIntQuotientDefinition,
} from "../../../runtime/wasmgc/values/bigint-division-bodies.js";
import {
  buildBigIntCompareDefinition,
  buildBigIntCompareNumberDefinition,
} from "../../../runtime/wasmgc/values/bigint-comparison-bodies.js";
import type { BigIntArithmetic } from "../../../shared/contracts/bigint-arithmetic.js";
import type { FuncHandle } from "../../../wasm/model/instructions.js";
import type { PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";
import type { NativeBigIntReservations } from "./native-bigint.js";

const EXT = { kind: "externref" } as const;
const ANY = { kind: "anyref" } as const;
const I32 = { kind: "i32" } as const;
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

/**
 * (#8377) The arithmetic row's own functions, each `(anyref, anyref, i32 flag) -> externref`, with the operations
 * each answers in the order of its flag.
 */
const ARITHMETIC_KERNELS = [
  { name: "bigint-quotient", build: buildBigIntQuotientDefinition, operations: ["divide", "remainder"] },
  { name: "bigint-power", build: buildBigIntPowerDefinition, operations: ["exponentiate"] },
  { name: "bigint-shift", build: buildBigIntShiftDefinition, operations: ["shiftLeft", "shiftRight"] },
  { name: "bigint-bitwise", build: buildBigIntBitwiseDefinition, operations: ["and", "or", "xor"] },
] as const satisfies readonly {
  name: string;
  build: (types: BigIntCarrierTypes) => ReturnType<typeof buildBigIntQuotientDefinition>;
  operations: readonly BigIntArithmetic[];
}[];

/** The rows of `js.object.bigint-arithmetic` and `js.object.bigint-compare*`. */
export const BIGINT_OPERATOR_ROWS = {
  "js.object.bigint-arithmetic": {
    signature: { params: [EXT, EXT, F64], results: [EXT] },
    own: ARITHMETIC_KERNELS.map(({ name, build }) => ({
      name,
      signature: { params: [ANY, ANY, I32], results: [EXT] },
      body: ({ bigints }: BigIntDependencies) => build(bigIntCarriers(bigints)),
    })),
    body: (
      { bigints }: BigIntDependencies,
      _tx: PhysicalModuleReservations,
      _helpers: unknown,
      kernels: readonly FuncHandle[],
    ) =>
      buildBigIntArithmeticDefinition(
        bigIntCarriers(bigints),
        ARITHMETIC_KERNELS.flatMap(({ operations }, kernel) =>
          operations.map((operation, flag) => ({ operation, handle: kernels[kernel]!, flag })),
        ),
      ),
  },
  "js.object.bigint-compare": {
    signature: { params: [EXT, EXT], results: [F64] },
    own: [
      {
        name: "bigint-order",
        signature: { params: [ANY, ANY], results: [I32] },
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
