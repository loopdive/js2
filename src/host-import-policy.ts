// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { jsCapabilities, JS_IMPORTS } from "./shared/contracts/js-host.js";
import { INTL_HOST, INTL_IMPORTS } from "./shared/contracts/direct-intl.js";
import { DIRECT_DOM, DOM_CALLS, DOM_LITERALS } from "./shared/contracts/direct-dom.js";
/** Says of every import of a module what it is for. On WasmGC, one that has no row here ends the compile. */
import { COMPONENT_ADAPTER } from "./shared/contracts/value-bridge-abi.js";
import { EMBEDDER_RANDOM } from "./shared/contracts/host-random.js";
import { EMBEDDER_CLOCK, EMBEDDER_MONOTONIC_CLOCK, EMBEDDER_WAKE } from "./shared/contracts/host-time.js";
import { EMBEDDER_PAGE, EMBEDDER_PAGE_TEXT } from "./shared/contracts/page-abi.js";
import { SHARED_BYTES_CAPABILITY, SHARED_BYTES_IMPORT } from "./shared/contracts/shared-bytes.js";
import { JS_STRING_COPIES, JS_STRING_MODULE } from "./shared/contracts/text-copy-abi.js";
import { THREAD_HOST_IMPORT } from "./shared/contracts/thread-host.js";
import { EMBEDDER_WEBGPU_KERNELS, WEBGPU_KERNEL_HOST } from "./shared/contracts/webgpu-kernels-abi.js";
import type { ImportIntent } from "./index.js";
import type { ModuleHeader, WasmModule } from "./ir/types.js";

export type HostImportPolicyClass = "platform-capability" | "value-adapter" | "instance-lifecycle" | "unknown";

export interface HostImportPolicy {
  readonly classification: HostImportPolicyClass;
  /** The capability, for one of the platform. */
  readonly family: string;
  readonly ownerIssue: number;
  /** Whether the compiler has an implementation of its own for a program without this import. */
  readonly nativeFallback: boolean;
  readonly reason: string;
}

export interface HostImportInventoryEntry extends HostImportPolicy {
  readonly module: string;
  readonly name: string;
  readonly kind: "func" | "global" | "memory" | "table" | "tag";
}

export interface HostImportInventorySummary {
  readonly total: number;
  readonly byClassification: Readonly<Record<HostImportPolicyClass, number>>;
  readonly byFamily: Readonly<Record<string, number>>;
}

const policy = (
  classification: HostImportPolicyClass,
  family: string,
  ownerIssue: number,
  nativeFallback: boolean,
  reason: string,
): HostImportPolicy => Object.freeze({ classification, family, ownerIssue, nativeFallback, reason });

/** A function of `env` that the embedder supplies. */
interface EmbedderService {
  readonly intent: ImportIntent;
  readonly policy: HostImportPolicy;
}

const embedderService = (
  { capabilityId, name }: { readonly capabilityId: string; readonly name: string },
  type: ImportIntent["type"],
  ownerIssue: number,
  reason: string,
): [string, EmbedderService] => [
  name,
  { intent: { type }, policy: policy("platform-capability", capabilityId, ownerIssue, false, reason) },
];

const EMBEDDER_SERVICES: ReadonlyMap<string, EmbedderService> = new Map([
  embedderService(EMBEDDER_CLOCK, "date_now", 4577, "explicit embedder clock"),
  embedderService(EMBEDDER_MONOTONIC_CLOCK, "monotonic_now", 9257, "explicit embedder clock that never goes back"),
  embedderService(EMBEDDER_WAKE, "wake_after", 9257, "explicit embedder timer that enters the program again"),
  ...jsCapabilities.flatMap((capabilityId) =>
    Object.keys(JS_IMPORTS[capabilityId]).map((name) =>
      embedderService({ capabilityId, name }, "js_host", 10527, "direct JS host call"),
    ),
  ),
  ...Object.keys(INTL_IMPORTS).map((name) =>
    embedderService({ ...INTL_HOST, name }, "direct_intl", 10358, "host Intl receiver"),
  ),
  ...Object.keys(DOM_CALLS).map((name) =>
    embedderService({ ...DIRECT_DOM, name }, "direct_dom", 10358, "direct document access"),
  ),
  embedderService(EMBEDDER_PAGE_TEXT, "page_exchange", 10358, "whole strings of a page request or reply"),
  embedderService(EMBEDDER_PAGE, "page_exchange", 9168, "explicit embedder page capability"),
  embedderService(EMBEDDER_RANDOM, "random_bits", 9387, "explicit embedder source of secure random bits"),
]);

/** The service of the embedder that `entry` imports. */
export const embedderServiceOf = ({
  module,
  name,
  desc,
}: WasmModule["imports"][number]): EmbedderService | undefined =>
  module === "env" && desc.kind === "func" ? EMBEDDER_SERVICES.get(name) : undefined;

/** The calls of WASI that a program without WASI replaces by its embedder's. */
const WASI_FAMILIES: Readonly<Record<string, string>> = {
  clock_time_get: "clock",
  random_get: "randomness",
};

function classifyImport(entry: WasmModule["imports"][number]): HostImportPolicy {
  const { module, name, desc } = entry;
  if (module === "env" && desc.kind === "tag" && name === "__exn")
    return policy("instance-lifecycle", "shared-exception-tag", 5226, true, "exception tag that linked modules share");
  if (module === COMPONENT_ADAPTER.module && name === COMPONENT_ADAPTER.name && desc.kind === "func")
    return policy(
      "value-adapter",
      "component-model",
      639,
      false,
      "call a declared WIT function through the linked adapter",
    );
  const service = embedderServiceOf(entry);
  if (service) return service.policy;
  if (
    (module === DOM_LITERALS && desc.kind === "global") ||
    (desc.kind === "func" && module === JS_STRING_MODULE && name === "concat")
  )
    return policy("value-adapter", "dom-string", 10358, true, "host string literal or concatenation");
  if (
    desc.kind === "func" &&
    module === JS_STRING_MODULE &&
    (name === "length" || Object.values<string>(JS_STRING_COPIES).includes(name))
  )
    return policy("value-adapter", "js-value-bridge", 9314, true, "copies a string between JavaScript and the module");
  if (module === "wasi_snapshot_preview1") {
    const family = WASI_FAMILIES[name];
    return policy("platform-capability", family ?? module, 4398, family !== undefined, "WASI Preview 1");
  }
  if (module === SHARED_BYTES_IMPORT || module === THREAD_HOST_IMPORT)
    return policy(
      "platform-capability",
      SHARED_BYTES_CAPABILITY,
      10122,
      false,
      "the memory that programs on threads share",
    );
  if (module === WEBGPU_KERNEL_HOST) {
    const family = EMBEDDER_WEBGPU_KERNELS.capabilityId;
    return policy("platform-capability", family, 9883, false, "explicit embedder graphics processor for kernels");
  }
  return policy("unknown", "undeclared-import", 6979, false, `no declared service is '${module}::${name}'`);
}

/** Build a deterministic, machine-readable policy inventory for every import. */
export function buildHostImportInventory(mod: ModuleHeader): HostImportInventoryEntry[] {
  return mod.imports.map((entry) =>
    Object.freeze({
      module: entry.module,
      name: entry.name,
      kind: entry.desc.kind,
      ...classifyImport(entry),
    }),
  );
}

/** Deterministic totals suitable for explain output and monotonic CI ratchets. */
export function summarizeHostImportInventory(
  inventory: readonly HostImportInventoryEntry[],
): HostImportInventorySummary {
  const byClassification: Record<HostImportPolicyClass, number> = {
    "platform-capability": 0,
    "value-adapter": 0,
    "instance-lifecycle": 0,
    unknown: 0,
  };
  const byFamily: Record<string, number> = Object.create(null);
  for (const entry of inventory) {
    byClassification[entry.classification] += 1;
    byFamily[entry.family] = (byFamily[entry.family] ?? 0) + 1;
  }
  return Object.freeze({
    total: inventory.length,
    byClassification: Object.freeze(byClassification),
    byFamily: Object.freeze(
      Object.fromEntries(Object.entries(byFamily).sort(([left], [right]) => left.localeCompare(right))),
    ),
  });
}
