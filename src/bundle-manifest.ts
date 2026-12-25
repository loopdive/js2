// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * Authoritative metadata for a statically merged npm-provider bundle (#2527).
 *
 * `wasm-merge` needs only core-Wasm imports and exports. js2wasm additionally
 * needs to retain the package/cache/ABI identities that are not representable
 * in the standard module sections, so the final bundle carries this custom
 * section after merge and metadata DCE have completed.
 */

import * as nodeCrypto from "node:crypto";
import { readCustomSections, withCustomSection } from "./emit/wasm-sections.js";
import type { LinkedProviderMetadata } from "./index.js";
import {
  canonicalProviderManifestJson,
  PROVIDER_COMPILER_ABI_VERSION,
  PROVIDER_LINKER_ABI_VERSION,
  type ProviderBoundaryManifest,
} from "./provider-manifest.js";

export const BUNDLE_MANIFEST_SECTION_NAME = "js2wasm.bundle.v1" as const;
export const BUNDLE_MANIFEST_FORMAT_VERSION = 1 as const;

export interface BundleProviderManifest {
  packageName: string;
  namespace: string;
  cacheKey: string;
  dependencies: string[];
  exports: string[];
  exportBoundaries: Record<string, ProviderBoundaryManifest>;
  sourceFingerprint: string;
}

export interface BundleManifestV1 {
  section: typeof BUNDLE_MANIFEST_SECTION_NAME;
  version: typeof BUNDLE_MANIFEST_FORMAT_VERSION;
  compilerAbiVersion: typeof PROVIDER_COMPILER_ABI_VERSION;
  linkerAbiVersion: typeof PROVIDER_LINKER_ABI_VERSION;
  rootModule: "js2wasm:root";
  rootExports: string[];
  /** Provider-before-consumer initialization/link order. */
  providers: BundleProviderManifest[];
  /** Final single-instance host adapter contract after provider consolidation. */
  hostMetadata: LinkedProviderMetadata;
}

const UTF8 = new TextEncoder();
const UTF8_FATAL = new TextDecoder("utf-8", { fatal: true });

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const manifestSections = (binary: Uint8Array): Uint8Array[] =>
  readCustomSections(binary, "bundle artifact")
    .filter(({ name }) => name === BUNDLE_MANIFEST_SECTION_NAME)
    .map(({ payload }) => payload);

function validateBundleManifest(value: unknown): BundleManifestV1 {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("bundle manifest is not an object");
  const manifest = value as Partial<BundleManifestV1>;
  if (manifest.section !== BUNDLE_MANIFEST_SECTION_NAME) throw new Error("bundle manifest section name mismatch");
  if (manifest.version !== BUNDLE_MANIFEST_FORMAT_VERSION) throw new Error("unsupported bundle manifest version");
  if (manifest.compilerAbiVersion !== PROVIDER_COMPILER_ABI_VERSION) throw new Error("bundle compiler ABI mismatch");
  if (manifest.linkerAbiVersion !== PROVIDER_LINKER_ABI_VERSION) throw new Error("bundle linker ABI mismatch");
  if (manifest.rootModule !== "js2wasm:root") throw new Error("bundle root module mismatch");
  if (!Array.isArray(manifest.rootExports) || manifest.rootExports.some((name) => typeof name !== "string")) {
    throw new Error("bundle manifest has invalid root exports");
  }
  if (new Set(manifest.rootExports).size !== manifest.rootExports.length) {
    throw new Error("bundle manifest has duplicate root exports");
  }
  if (!Array.isArray(manifest.providers)) throw new Error("bundle manifest has invalid providers");
  const availableProviders = new Set<string>();
  for (const provider of manifest.providers) {
    if (
      !provider ||
      typeof provider !== "object" ||
      typeof provider.packageName !== "string" ||
      typeof provider.namespace !== "string" ||
      typeof provider.cacheKey !== "string" ||
      typeof provider.sourceFingerprint !== "string" ||
      !Array.isArray(provider.dependencies) ||
      provider.dependencies.some((name) => typeof name !== "string") ||
      !Array.isArray(provider.exports) ||
      provider.exports.some((name) => typeof name !== "string") ||
      !provider.exportBoundaries ||
      typeof provider.exportBoundaries !== "object"
    ) {
      throw new Error("bundle manifest has an invalid provider");
    }
    if (!/^[0-9a-f]{64}$/.test(provider.cacheKey) || !/^[0-9a-f]{64}$/.test(provider.sourceFingerprint)) {
      throw new Error("bundle manifest has an invalid provider hash");
    }
    if (
      !provider.namespace.startsWith(`js2wasm:npm:${provider.packageName}:`) ||
      !provider.namespace.endsWith(provider.cacheKey.slice(0, 16)) ||
      availableProviders.has(provider.namespace)
    ) {
      throw new Error("bundle manifest has an invalid provider namespace");
    }
    if (provider.dependencies.some((dependency) => !availableProviders.has(dependency))) {
      throw new Error("bundle manifest providers are not in dependency order");
    }
    if (new Set(provider.exports).size !== provider.exports.length) {
      throw new Error("bundle manifest has duplicate provider exports");
    }
    const boundaries = provider.exportBoundaries as unknown as Record<string, unknown>;
    for (const name of provider.exports) {
      const boundary = boundaries[name];
      if (
        !isRecord(boundary) ||
        (boundary.kind !== "function" && boundary.kind !== "getter" && boundary.kind !== "namespaceGetter") ||
        typeof boundary.field !== "string" ||
        boundary.field.length === 0
      ) {
        throw new Error("bundle manifest has an invalid provider boundary");
      }
    }
    availableProviders.add(provider.namespace);
  }
  if (
    !manifest.hostMetadata ||
    typeof manifest.hostMetadata !== "object" ||
    !Array.isArray(manifest.hostMetadata.imports) ||
    !Array.isArray(manifest.hostMetadata.stringPool) ||
    manifest.hostMetadata.stringPool.some((value) => typeof value !== "string")
  ) {
    throw new Error("bundle manifest has invalid host metadata");
  }
  for (const entry of manifest.hostMetadata.imports) {
    if (
      !isRecord(entry) ||
      typeof entry.module !== "string" ||
      typeof entry.name !== "string" ||
      (entry.kind !== "func" && entry.kind !== "global") ||
      !isRecord(entry.intent)
    ) {
      throw new Error("bundle manifest has an invalid host import descriptor");
    }
  }
  return manifest as BundleManifestV1;
}

export function appendBundleManifest(binary: Uint8Array, manifest: BundleManifestV1): Uint8Array {
  if (manifestSections(binary).length !== 0) {
    throw new Error("bundle artifact already contains a manifest custom section");
  }
  const json = canonicalProviderManifestJson(manifest);
  return withCustomSection(binary, BUNDLE_MANIFEST_SECTION_NAME, UTF8.encode(json));
}

export function decodeBundleManifest(binary: Uint8Array): BundleManifestV1 {
  const matching = manifestSections(binary);
  if (matching.length === 0) throw new Error("bundle artifact is missing its manifest custom section");
  if (matching.length !== 1) throw new Error("bundle artifact has duplicate manifest custom sections");
  let json: string;
  try {
    json = UTF8_FATAL.decode(matching[0]);
  } catch {
    throw new Error("bundle manifest is not valid UTF-8");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error("bundle manifest is not valid JSON");
  }
  const manifest = validateBundleManifest(parsed);
  if (canonicalProviderManifestJson(manifest) !== json) throw new Error("bundle manifest is not canonical JSON");
  return manifest;
}

export function bundleArtifactHash(binary: Uint8Array): string {
  return nodeCrypto.createHash("sha256").update(binary).digest("hex");
}
