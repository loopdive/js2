// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { transform } from "esbuild";
import { MODULE_SIZE_LANES } from "./landing-benchmark-corpus.mjs";

export async function minifiedJavaScriptByteLength(source) {
  const result = await transform(source, {
    format: "esm",
    legalComments: "none",
    loader: "js",
    minify: true,
    target: "es2022",
  });
  return Buffer.byteLength(result.code);
}

export function formatModuleByteSize(bytes) {
  assertPositiveInteger(bytes, "bytes");
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`;
  return `${(bytes / 1_000).toFixed(1)} kB`;
}

export function buildLandingModuleSizeRows({ programId, jsBytes, ...sizes }) {
  if (typeof programId !== "string" || !programId) throw new Error("programId must be a non-empty string");
  assertPositiveInteger(jsBytes, "jsBytes");
  return Object.entries(MODULE_SIZE_LANES).map(([name, key]) => {
    const value = sizes[key];
    assertPositiveInteger(value, key);
    return { name, path: programId, value, label: formatModuleByteSize(value), jsUs: jsBytes };
  });
}

function assertPositiveInteger(value, name) {
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer`);
}
