// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8402, #9537) The numbers a program without a host makes itself, each from a state global of this module: the
 * realm's `Math.random`, and the time. `native-source-objects.ts` serves each contract by calling its `next`.
 */
import { CLOCK_NOW } from "../../../shared/contracts/host-time.js";
import type { Instr, ValType } from "../../../wasm/model/instructions.js";
import { MATH_RANDOM_SEED, MATH_RANDOM_STATE, buildMathRandomBody } from "../../../wasm/physical/math-random.js";
import type { PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";
import type { NativeSourceObjectRow } from "./native-source-objects.js";

interface NumberSource {
  readonly state: { readonly name: string; readonly type: ValType; readonly init: Instr };
  readonly next: string;
  /** `() -> f64`, which also moves the state on. */
  body(state: number): Instr[];
}

/** 1024 questions take a millisecond. A power of two, so that no sum is rounded. */
const TIME_OF_A_QUESTION = 2 ** -10;

const SOURCES = {
  "js.object.math-random": {
    state: {
      name: MATH_RANDOM_STATE,
      type: { kind: "i64" },
      init: { op: "i64.const", value: MATH_RANDOM_SEED },
    },
    next: ":math-random:next",
    body: buildMathRandomBody,
  },
  // Time starts at the epoch, and passes only because the program asks: so a loop that waits for a later time ends.
  [CLOCK_NOW]: {
    state: { name: ":clock:state", type: { kind: "f64" }, init: { op: "f64.const", value: 0 } },
    next: ":clock:next",
    body: (state) => [
      { op: "global.get", index: state },
      { op: "f64.floor" },
      { op: "global.get", index: state },
      { op: "f64.const", value: TIME_OF_A_QUESTION },
      { op: "f64.add" },
      { op: "global.set", index: state },
    ],
  },
} satisfies Record<string, NumberSource>;
type StatefulNumber = keyof typeof SOURCES;

/** The row's one helper is the source's `next` ({@link reserveStatefulNumbers}), bound at reservation. */
const CALLS_NEXT: NativeSourceObjectRow = {
  signature: { params: [], results: [{ kind: "f64" }] },
  body: (_dependencies, _tx, _helpers, [next]) => ({ locals: [], body: [{ op: "call", funcIdx: next! }] }),
};
export const STATEFUL_NUMBER_ROWS: Readonly<Record<StatefulNumber, NativeSourceObjectRow>> = {
  "js.object.math-random": CALLS_NEXT,
  [CLOCK_NOW]: CALLS_NEXT,
};

/** The sources of the contracts among `features`. */
export const reserveStatefulNumbers = (tx: PhysicalModuleReservations, realmKey: string, features: readonly string[]) =>
  (Object.keys(SOURCES) as StatefulNumber[])
    .filter((feature) => features.includes(feature))
    .map((feature) => {
      const source: NumberSource = SOURCES[feature];
      const [state, next] = [realmKey + source.state.name, realmKey + source.next];
      return {
        feature,
        source,
        state: tx.reserveGlobal(state, state, source.state.type, true),
        next: tx.reserveFunction(next, next, { params: [], results: [{ kind: "f64" }] }),
      } as const;
    });
export type StatefulNumberReservations = ReturnType<typeof reserveStatefulNumbers>;

export function fillStatefulNumbers(tx: PhysicalModuleReservations, reserved: StatefulNumberReservations): void {
  for (const { source, state, next } of reserved) {
    tx.fillGlobal(state, [source.state.init]);
    tx.fillFunction(next, { locals: [], body: source.body(tx.physicalIndex(state)) });
  }
}
