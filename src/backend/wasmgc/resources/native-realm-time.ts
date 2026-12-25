// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8920) The rows of the contracts of `host-time.ts`, as a program without a clock answers them. */
import { AGENT_NOW, AGENT_REST, AGENT_WAIT, CLOCK_NOW } from "../../../shared/contracts/host-time.js";
import type { NativeSourceObjectRow } from "./native-source-objects.js";

const F64 = { kind: "f64" } as const;

/** `(recorded, deadline) -> f64`: the time passes at once. */
const WAITED: NativeSourceObjectRow = {
  signature: { params: [F64, F64], results: [F64] },
  body: () => ({
    locals: [],
    body: [{ op: "local.get", index: 0 }, { op: "local.get", index: 1 }, { op: "f64.max" }],
  }),
};

export const TIME_ROWS: Readonly<
  Record<typeof CLOCK_NOW | typeof AGENT_NOW | typeof AGENT_WAIT | typeof AGENT_REST, NativeSourceObjectRow>
> = {
  [CLOCK_NOW]: {
    signature: { params: [], results: [F64] },
    body: () => ({ locals: [], body: [{ op: "f64.const", value: 0 }] }),
  },
  [AGENT_NOW]: {
    signature: { params: [F64], results: [F64] },
    body: () => ({ locals: [], body: [{ op: "local.get", index: 0 }] }),
  },
  [AGENT_WAIT]: WAITED,
  [AGENT_REST]: WAITED,
};
