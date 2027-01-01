// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Ordinary private files supply a path. Node also identifies its entry and the URL of an eval module. */
export type VirtualLocation =
  | string
  | { readonly filename: string; readonly main: boolean; readonly evalModule: boolean };

/** The loader uses a .mjs entry for module classification. Node exposes only its eval label. */
export function nodeLocation(guest: string, main: boolean, evalModule: boolean) {
  return { filename: evalModule ? guest.slice(0, -4) : guest, main, evalModule };
}

/** Never expose an absolute build path or an out-of-project dependency as a guest path. */
export function virtualFilename(name: string): string | undefined {
  const relative = name.replace(/^\.\//, "");
  if (/[\\:<>\0]/.test(relative) || relative.split("/").some((part) => !part || part === "." || part === ".."))
    return undefined;
  return "/" + relative;
}
