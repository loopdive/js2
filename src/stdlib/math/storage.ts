// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Accessors of the library's module state, and the storage of the trigonometric argument reduction (`rem-pio2.ts`,
// `kernel-rem-pio2.ts`). The dialect has neither arrays nor a second result, so the reduced argument (two doubles), the
// working arrays and the constant tables are module state behind physical Wasm leaves
// (`src/wasm/physical/math-storage.ts`), which the dialect bodies call like any sibling. Every reduction writes a slot
// before it reads it, and none can run inside another: a library body calls no user code.
//
// The tables are fdlibm's; those two files carry its notice.
import {
  buildMathElementGetBody,
  buildMathElementSetBody,
  buildMathPairSetBody,
  buildMathScalarGetBody,
  type MathGlobal,
  type MathStorage,
} from "../../wasm/physical/math-storage.js";
import type { MathLibraryFunction, MathStorageFunction } from "./index.js";

/** `npio2_hw`: entry n - 1 is the high word of n*pi/2. */
const PIO2_MULTIPLE_HIGH_WORDS: readonly number[] = [
  0x3ff921fb, 0x400921fb, 0x4012d97c, 0x401921fb, 0x401f6a7a, 0x4022d97c, 0x4025fdbb, 0x402921fb, 0x402c463a,
  0x402f6a7a, 0x4031475c, 0x4032d97c, 0x40346b9c, 0x4035fdbb, 0x40378fdb, 0x403921fb, 0x403ab41b, 0x403c463a,
  0x403dd85a, 0x403f6a7a, 0x40407e4c, 0x4041475c, 0x4042106c, 0x4042d97c, 0x4043a28c, 0x40446b9c, 0x404534ac,
  0x4045fdbb, 0x4046c6cb, 0x40478fdb, 0x404858eb, 0x404921fb,
];

/** `ipio2`: the binary fraction of 2/pi in 24-bit digits. */
const TWO_OVER_PI_DIGITS: readonly number[] = [
  0xa2f983, 0x6e4e44, 0x1529fc, 0x2757d1, 0xf534dd, 0xc0db62, 0x95993c, 0x439041, 0xfe5163, 0xabdebb, 0xc561b7,
  0x246e3a, 0x424dd2, 0xe00649, 0x2eea09, 0xd1921c, 0xfe1deb, 0x1cb129, 0xa73ee8, 0x8235f5, 0x2ebb44, 0x84e99c,
  0x7026b4, 0x5f7e41, 0x3991d6, 0x398353, 0x39f49c, 0x845f8b, 0xbdf928, 0x3b1ff8, 0x97ffde, 0x05980f, 0xef2f11,
  0x8b5a0a, 0x6d1f6d, 0x367ecf, 0x27cb09, 0xb74f46, 0x3f669e, 0x5fea2d, 0x7527ba, 0xc7ebe5, 0xf17b3d, 0x0739f7,
  0x8a5292, 0xea6bfb, 0x5fb11f, 0x8d5d08, 0x560330, 0x46fc7b, 0x6babf0, 0xcfbc20, 0x9af436, 0x1da9e3, 0x91615e,
  0xe61b08, 0x659985, 0x5f14a0, 0x68408d, 0xffd880, 0x4d7327, 0x310606, 0x1556ca, 0x73a8c9, 0x60e27b, 0xc08c6b,
];

/** `PIo2`: pi/2 as a sum of doubles of 24 significant bits. */
const PIO2_PIECES: readonly number[] = [
  1.570796251296997, 7.549789415861596e-8, 5.390302529957765e-15, 3.282003415807913e-22, 1.270655753080676e-29,
  1.2293330898111133e-36, 2.7337005381646456e-44, 2.1674168387780482e-51,
];

/** Where each table starts in the one the module holds, `npio2_hw` being the first. */
export const TWO_OVER_PI_OFFSET = PIO2_MULTIPLE_HIGH_WORDS.length;
export const PIO2_PIECES_OFFSET = TWO_OVER_PI_OFFSET + TWO_OVER_PI_DIGITS.length;

const HEAD: MathGlobal = { name: "__math_trig_head", kind: "scalar" };
const TAIL: MathGlobal = { name: "__math_trig_tail", kind: "scalar" };
/** The working arrays: 3 + 4 * 20 slots. */
const SCRATCH: MathGlobal = { name: "__math_trig_scratch", kind: "scratch", slots: 83 };
const TABLE: MathGlobal = {
  name: "__math_trig_table",
  kind: "table",
  values: [...PIO2_MULTIPLE_HIGH_WORDS, ...TWO_OVER_PI_DIGITS, ...PIO2_PIECES],
};

/** An accessor whose builder takes the indices of the globals in `uses`, then the array type. */
export function storageAccessor(
  name: string,
  arity: MathStorageFunction["arity"],
  uses: readonly MathGlobal[],
  build: (...indices: number[]) => ReturnType<MathStorageFunction["buildOver"]>,
): MathLibraryFunction {
  const buildOver = ({ arrayType, globals }: MathStorage) =>
    build(...uses.map((global) => globals.get(global)!), arrayType);
  return { name, arity, callees: [], uses, buildOver };
}

/** The head of the last reduced argument. */
export const TRIG_REMAINDER_HEAD = storageAccessor("__math_trig_head", 0, [HEAD], buildMathScalarGetBody);

/** The tail of the last reduced argument. */
export const TRIG_REMAINDER_TAIL = storageAccessor("__math_trig_tail", 0, [TAIL], buildMathScalarGetBody);

/** Stores a reduced argument (head, tail); answers the head. */
export const TRIG_REMAINDER_SET = storageAccessor("__math_trig_remainder_set", 2, [HEAD, TAIL], buildMathPairSetBody);

/** The scratch slot `i`. */
export const TRIG_SCRATCH_GET = storageAccessor("__math_scratch_get", 1, [SCRATCH], buildMathElementGetBody);

/** Stores `v` in scratch slot `i`; answers `v`. */
export const TRIG_SCRATCH_SET = storageAccessor("__math_scratch_set", 2, [SCRATCH], buildMathElementSetBody);

/** Entry `i` of the constant table of the argument reduction. */
export const TRIG_TABLE = storageAccessor("__math_trig_table", 1, [TABLE], buildMathElementGetBody);

/** In library order. */
export const TRIG_STORAGE_FUNCTIONS: readonly MathLibraryFunction[] = [
  TRIG_REMAINDER_HEAD,
  TRIG_REMAINDER_TAIL,
  TRIG_REMAINDER_SET,
  TRIG_SCRATCH_GET,
  TRIG_SCRATCH_SET,
  TRIG_TABLE,
];
