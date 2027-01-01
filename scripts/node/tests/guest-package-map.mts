// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { GuestPackageMap } from "../../../src/node/contracts/eval-command.ts";
import { physical } from "./eval-command.mts";

/** Resolve relative URLs against the real guest map, never against the worker's temporary copy. */
function translate(root: string, { filename, source }: GuestPackageMap) {
  let config;
  try {
    config = JSON.parse(source);
  } catch {
    return source; // Let Node report the original syntax failure.
  }
  const base = pathToFileURL(filename);
  for (const entry of Object.values<{ url?: string }>(config?.packages ?? {})) {
    if (typeof entry?.url !== "string") continue;
    const url = new URL(entry.url, base);
    if (url.protocol !== "file:") continue;
    const file = physical(root, fileURLToPath(url));
    const host = pathToFileURL(file);
    if (url.pathname.endsWith("/") && !host.pathname.endsWith("/")) host.pathname += "/";
    host.search = url.search;
    host.hash = url.hash;
    entry.url = host.href;
  }
  return JSON.stringify(config);
}

export async function withGuestMap<T>(
  root: string,
  map: GuestPackageMap | undefined,
  build: (file: string) => Promise<T>,
) {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "js2-map-"));
  try {
    const file = join(directory, "map.json");
    // A missing guest config is also resolved by Node, against an empty private directory.
    if (map) writeFileSync(file, translate(root, map));
    return await build(file);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
