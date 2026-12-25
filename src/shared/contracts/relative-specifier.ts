// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** How a specifier in the file `from` spells the file `to`: `./name` or `../name`. */
export function relativeSpecifier(from: string, to: string): string {
  const base = from.split("/").slice(0, -1);
  const path = to.split("/");
  let shared = 0;
  while (shared < base.length && shared < path.length - 1 && base[shared] === path[shared]) shared++;
  const up = base.slice(shared).map(() => "..");
  return [...(up.length > 0 ? up : ["."]), ...path.slice(shared)].join("/");
}
