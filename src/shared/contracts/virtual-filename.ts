// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Never expose an absolute build path or an out-of-project dependency as a guest path. */
export function virtualFilename(name: string): string | undefined {
  const relative = name.replace(/^\.\//, "");
  if (/[\\:<>\0]/.test(relative) || relative.split("/").some((part) => !part || part === "." || part === ".."))
    return undefined;
  return "/" + relative;
}
