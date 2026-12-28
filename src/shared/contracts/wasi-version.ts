// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** Command formats. The 0.2 adapter supplies its own WIT. 0.3 uses the oldest compatible interfaces by default. */
const LATEST = "0.3.3";
const VERSIONS = {
  "0.1": "0.1",
  "0.1.0": "0.1",
  "0.2": "0.2",
  "0.3": "0.3.0",
  "0.3.0": "0.3.0",
  "0.3.1": "0.3.1",
  "0.3.2": "0.3.2",
  [LATEST]: LATEST,
  latest: LATEST,
} as const;

export type WasiVersion = keyof typeof VERSIONS;
export type Preview3Version = Exclude<(typeof VERSIONS)[WasiVersion], "0.1" | "0.2">;

export function isWasiVersion(value: unknown): value is WasiVersion {
  return typeof value === "string" && Object.hasOwn(VERSIONS, value);
}

export const wasiFormat = (version: WasiVersion) => VERSIONS[version];
