// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { CurrentPreparedIrAsyncRuntime } from "../runtime/contracts/prepared.js";
import { ASYNC_RUNTIME_PROVIDERS } from "../runtime/async-providers.js";
import { preparedIrDataMismatch } from "./data.js";
import { gap } from "./prepared-async-frame-layout.js";
import type { NativeFrameBridge } from "./prepared-async-frame-contracts.js";

/**
 * A native frame's bridge requirements: `bridge(role)` admits a role only when the runtime selected the canonical
 * native provider for it, and `bridges` collects each admitted role once, in first-use order.
 */
export function nativeFrameBridges(runtime: CurrentPreparedIrAsyncRuntime) {
  const bridges = new Map<NativeFrameBridge["role"], NativeFrameBridge>();
  const bridge = (role: NativeFrameBridge["role"]): NativeFrameBridge => {
    const feature = role === "async.value.undefined" ? "value.undefined" : "promise.number.bridge";
    const canonical = ASYNC_RUNTIME_PROVIDERS.find((row) => row.id === `native.${feature}`);
    const selected = runtime.providers?.filter((row) => row.feature === feature || row.id === canonical?.id);
    if (!canonical || selected?.length !== 1 || preparedIrDataMismatch(selected[0], canonical) !== undefined)
      return gap(`missing canonical native ${feature} provider`);
    const existing = bridges.get(role);
    if (existing) return existing;
    const requirement = { kind: "native-helper" as const, role };
    bridges.set(role, requirement);
    return requirement;
  };
  return { bridge, bridges };
}
