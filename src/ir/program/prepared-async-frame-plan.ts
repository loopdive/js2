// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { freezePreparedIrValue } from "./data.js";
import { gap, frameLayout, frameOutcome, withResultField } from "./prepared-async-frame-layout.js";
import { planFrame } from "./prepared-frame-planning.js";
import type {
  PreparedHostAsyncFrameInput,
  PreparedHostAsyncFrameOutcome,
  PreparedHostAsyncFramePlan,
} from "./prepared-async-frame-contracts.js";
const ext = { kind: "externref" } as const;
export type {
  PreparedAsyncFrameSignatureType,
  PreparedAsyncFrameCallable,
  PreparedHostAsyncFrameInput,
  PreparedHostAsyncFrameOutcome,
  PreparedHostAsyncFramePlan,
} from "./prepared-async-frame-contracts.js";

/** Data-only preflight. Acceptance must rederive it against its exact current projection before allocation. */
export function planPreparedHostAsyncFrame(input: PreparedHostAsyncFrameInput): PreparedHostAsyncFrameOutcome {
  return frameOutcome(input, "prepared-host-async-frame", () => {
    const { fields, layout, resolved, callbacks } = planFrame(input, {
      mode: "host",
      kind: "async-function",
      layout: (runtime) => withResultField(frameLayout(runtime), ext),
      resolve: (runtime, declarations) => {
        const imports = declarations.imports(runtime);
        return {
          imports,
          bridge: (capability: (typeof imports)[number]["capability"]) => {
            const row = imports.find((row) => row.capability === capability);
            if (!row) return gap(`missing selected ${capability} adapter`);
            return { kind: "helper" as const, bindingId: row.bindingId };
          },
        };
      },
    });
    const plan: PreparedHostAsyncFramePlan = {
      ...fields,
      kind: "host",
      callbacks,
      resultField: layout.resultField,
      imports: resolved.imports,
    };
    return freezePreparedIrValue(plan) as PreparedHostAsyncFramePlan;
  });
}
