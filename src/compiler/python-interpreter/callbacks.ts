// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { readCustomSections } from "../../emit/wasm-sections.js";

/** Only Clang can distinguish a callback from another wasm32 pointer. Check its slot against the linked function. */
export function* callbacks(
  path: string,
  library: Uint8Array,
  entries: ReadonlyMap<string, number>,
  arities: ReadonlyMap<string, number>,
) {
  const seen = new Set<string>();
  const invalid = () => new Error(`Invalid callback declaration in ${path}`);
  for (const section of readCustomSections(library, path)) {
    if (section.name !== "js2.callbacks") continue;
    const slots: unknown = JSON.parse(new TextDecoder().decode(section.payload));
    if (!Array.isArray(slots)) throw invalid();
    for (const slot of slots) {
      if (!Array.isArray(slot) || slot.length !== 3) throw invalid();
      const [name, argument, kind] = slot;
      const address = entries.get(name);
      const key = `${address}:${argument}`;
      // -1 means the declaration is known but its signature has no typed invoker.
      if (
        !address ||
        !Number.isInteger(argument) ||
        argument < 0 ||
        argument >= (arities.get(name) ?? 0) ||
        !Number.isInteger(kind) ||
        (kind !== -1 && (kind < 2 || kind >= 2 ** 30)) ||
        seen.has(key)
      )
        throw invalid();
      seen.add(key);
      yield { address, argument, kind };
    }
  }
}
