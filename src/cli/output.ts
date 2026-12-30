// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { basename } from "node:path";

// npm symlinks keep the command name. Windows and pnpm shims can pass the actual entry path.
export const wasmCommand = (entry: string): boolean =>
  /^js2wasm(?:-standalone)?(?:\.m?js|\.exe)?$/i.test(basename(entry));

/** These options select a module unless the user explicitly requested a native build.
 * The parser calls this only for flags, since an option value can itself look like a flag. */
export function requestsModule(flag: string): boolean {
  return /^--(beside-linear|no-wat|no-dts|regexp-link|js-string-builtins|direct-intl|cpu-profile|threads|wasi-version)(=|$)/.test(
    flag,
  );
}
