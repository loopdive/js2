// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { ImportDescriptor } from "./index.js";
import type { CompileTargetProfile } from "./target-profile.js";

import {
  DOM_CAPABILITY_HEADERS,
  DOM_CAPABILITY_IMPORT_NAMES,
  DOM_INTERACTION_IMPORT_NAMES,
  domCapabilityOps,
  type DomCapabilityId,
  type DomCapabilityImportName,
  type DomCapabilityOp,
} from "./shared/contracts/dom-capability-ops.js";

export { DOM_CAPABILITY_IMPORT_NAMES, DOM_INTERACTION_IMPORT_NAMES };

/** Exact standalone embedder ABI for the bounded DOM subtree capability. */
export const DOM_CAPABILITY_ID = "dom" as const;
export const DOM_CAPABILITY_PERMISSIONS = DOM_CAPABILITY_HEADERS.dom.permissions;

interface DomImportContract<N extends DomCapabilityImportName> {
  readonly name: N;
  readonly kind: "func";
  readonly params: readonly string[];
  readonly results: readonly string[];
}

export type DomCapabilityImportContract = DomImportContract<DomCapabilityImportName<"dom">>;

function importContracts<R extends DomCapabilityOp>(ops: readonly R[]): readonly DomImportContract<R["importName"]>[] {
  return Object.freeze(
    ops.map(({ importName, params, results }) =>
      Object.freeze({ name: importName, kind: "func" as const, params, results }),
    ),
  );
}

export const DOM_CAPABILITY_IMPORTS = importContracts(domCapabilityOps("dom"));

/** Frozen optional Calendar interaction ABI; base dom@1 remains unchanged. */
export const DOM_INTERACTION_CAPABILITY_ID = "dom-interaction" as const;
export const DOM_INTERACTION_CAPABILITY_PERMISSIONS = DOM_CAPABILITY_HEADERS["dom-interaction"].permissions;

export type DomInteractionImportContract = DomImportContract<DomCapabilityImportName<"dom-interaction">>;

export const DOM_INTERACTION_CAPABILITY_IMPORTS = importContracts(domCapabilityOps("dom-interaction"));

// Authority checks must never depend on a caller-mutable collection. The
// exported tuple above is useful for manifests/tests; this private membership
// table is the only source used by the runtime/codegen guards.
const DOM_CAPABILITY_IMPORT_NAME_SET: ReadonlySet<string> = new Set(DOM_CAPABILITY_IMPORT_NAMES);
const DOM_INTERACTION_IMPORT_NAME_SET: ReadonlySet<string> = new Set(DOM_INTERACTION_IMPORT_NAMES);

export function isDomCapabilityImportName(name: string): name is DomCapabilityImportContract["name"] {
  return DOM_CAPABILITY_IMPORT_NAME_SET.has(name);
}

export function isDomInteractionImportName(name: string): name is DomInteractionImportContract["name"] {
  return DOM_INTERACTION_IMPORT_NAME_SET.has(name);
}

/** One key per exact descriptor surface; a declared global has no class. */
const descriptorSurfaceKey = (name: string, className: string | null, action: string, member: string, arity: number) =>
  `${name}:${className ?? ""}:${action}:${member}:${arity}`;

function descriptorKey(descriptor: ImportDescriptor): string | undefined {
  if (descriptor.module !== "env" || descriptor.kind !== "func") return undefined;
  const { intent } = descriptor;
  const arity = descriptor.paramCount ?? -1;
  if (intent.type === "declared_global") {
    return descriptorSurfaceKey(descriptor.name, null, "global", intent.name, arity);
  }
  if (intent.type !== "extern_class") return undefined;
  return descriptorSurfaceKey(descriptor.name, intent.className, intent.action, intent.member ?? "", arity);
}

/** Exact typed descriptor surface authenticated by the standalone adapter. */
export function isDomCapabilityImportDescriptor(descriptor: ImportDescriptor): boolean {
  const key = descriptorKey(descriptor);
  return key !== undefined && DOM_CAPABILITY_DESCRIPTOR_KEYS.has(key);
}

/** Exact typed descriptor surface of the optional DOM-interaction extension. */
export function isDomInteractionImportDescriptor(descriptor: ImportDescriptor): boolean {
  const key = descriptorKey(descriptor);
  return key !== undefined && DOM_INTERACTION_DESCRIPTOR_KEYS.has(key);
}

/**
 * True for a descriptor that attempts to occupy the bounded DOM surface. A
 * candidate that is not exact must fail closed instead of reaching the broad
 * compatibility resolver.
 */
export function isDomCapabilityDescriptorCandidate(descriptor: ImportDescriptor): boolean {
  if (descriptor.module !== "env") return false;
  if (isDomCapabilityImportName(descriptor.name) || isDomInteractionImportName(descriptor.name)) return true;
  const { intent } = descriptor;
  return (
    intent.type === "declared_global" ||
    // A separately authenticated ambient global or external API needs its own
    // adapter. Once closed dom@1 is active, no broad resolver may sit beside it
    // and acquire DOM authority through a mixin or derived interface name.
    intent.type === "extern_class"
  );
}

/** Require the frozen adapter manifest to retain the exact closed dom@1 owner. */
export function requiresExactDomCapabilityAdapter(
  imports: readonly ImportDescriptor[],
  capabilities: readonly { readonly id: string; readonly selectedProviders: readonly string[] }[],
  targetProfile: CompileTargetProfile,
): boolean {
  const selected = capabilities.some(
    ({ id, selectedProviders }) => id === DOM_CAPABILITY_ID && selectedProviders.includes("embedder"),
  );
  const interactionSelected = capabilities.some(
    ({ id, selectedProviders }) => id === DOM_INTERACTION_CAPABILITY_ID && selectedProviders.includes("embedder"),
  );
  const contractNamed = imports.some(
    (descriptor) =>
      isDomCapabilityImportName(descriptor.name) ||
      isDomInteractionImportName(descriptor.name) ||
      (descriptor.intent.type === "declared_global" && descriptor.intent.name === "document"),
  );
  if (!selected) {
    if (interactionSelected) {
      throw new TypeError("DOM interaction imports require the exact validated dom@1 embedder capability");
    }
    const coherentJavaScriptHost =
      targetProfile.target === "gc" &&
      targetProfile.backend === "wasmgc" &&
      targetProfile.environment === "javascript" &&
      targetProfile.capabilityPolicy === "ambient-js";
    if (!coherentJavaScriptHost && contractNamed) {
      throw new TypeError("Explicit DOM imports require the exact validated dom@1 embedder capability");
    }
    return false;
  }
  if (
    imports.some(
      (descriptor) =>
        isDomCapabilityDescriptorCandidate(descriptor) &&
        !isDomCapabilityImportDescriptor(descriptor) &&
        !(interactionSelected && isDomInteractionImportDescriptor(descriptor)),
    )
  ) {
    throw new TypeError("Explicit DOM imports require the exact validated dom@1 embedder capability");
  }
  if (imports.some(({ name }) => isDomInteractionImportName(name)) !== interactionSelected) {
    throw new TypeError("DOM interaction imports require the exact validated dom-interaction@1 capability");
  }
  return true;
}

/** True only after the companion interaction provider survived exact validation. */
export function requiresExactDomInteractionCapabilityAdapter(
  capabilities: readonly { readonly id: string; readonly selectedProviders: readonly string[] }[],
): boolean {
  return capabilities.some(
    ({ id, selectedProviders }) => id === DOM_INTERACTION_CAPABILITY_ID && selectedProviders.includes("embedder"),
  );
}

function descriptorKeys(capability: DomCapabilityId): ReadonlySet<string> {
  return new Set(
    domCapabilityOps(capability).map(({ importName, className, action, member, params }) =>
      descriptorSurfaceKey(importName, className, action, member, params.length),
    ),
  );
}

const DOM_CAPABILITY_DESCRIPTOR_KEYS = descriptorKeys("dom");
const DOM_INTERACTION_DESCRIPTOR_KEYS = descriptorKeys("dom-interaction");

/** Collision-safe, compiler-owned native-string readout used only by dom@1. */
export const DOM_STRING_PREPARE_EXPORT = "__\0js2_dom_string_prepare";
export const DOM_STRING_PREPARE_PHYSICAL_BASE = "$dp";
export const DOM_STRING_CHAR_EXPORT = "__\0js2_dom_string_char";
export const DOM_STRING_CHAR_PHYSICAL_BASE = "$dc";
/** Optional exact arity-zero dispatcher published only for DOM interaction. */
export const DOM_CALLBACK_DISPATCH_EXPORT = "__\0js2_dom_callback_dispatch";
export const DOM_CALLBACK_DISPATCH_PHYSICAL_BASE = "$dd";
/** Private trailing carrier field whose singleton value authenticates DOM callbacks. */
export const DOM_CALLBACK_AUTHORITY_FIELD = "$domCallbackAuthority";
export const DOM_STRING_MANIFEST_EXPORT = "__\0js2_dom_string_manifest";
export const DOM_STRING_MANIFEST_PHYSICAL_BASE = "$dx";
export const DOM_STRING_MARKER_EXPORT = "__\0js2_dom_string_marker";
export const DOM_STRING_MARKER_PHYSICAL_BASE = "$dy";
export const DOM_STRING_BINDINGS_EXPORT = "__\0js2_dom_string_bindings";
export const DOM_STRING_BINDINGS_PHYSICAL_BASE = "$dz";
export const DOM_STRING_MANIFEST_MAGIC = 0x5a600001;
