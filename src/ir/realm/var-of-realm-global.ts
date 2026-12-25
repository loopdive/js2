// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { RepeatedGlobals } from "../../shared/var-declaration-lists.js";
import type { ts } from "../../ts-api.js";
import { ownRefusal } from "../control-flow/abort-bodies.js";
import { IrUnsupportedError } from "../outcomes.js";
import { scriptVarEntries } from "../realm-library/demand.js";
import { type GlobalNamesByKey, scriptVarOfRealmGlobal } from "./builtin-global-binding.js";
import { earlyGlobalVarReads } from "./early-global-var-read.js";

/**
 * Refuses by the name of a script `var` that binds a global of the realm: (#7354 G1) a bare one the realm serves, which
 * the top level owns, or (#8718) the early read of any, which its function owns. (#8373) And a `var` of a name in
 * `unbacked`, the libraries' globals where no script variable is a property, (#8679) or of a built-in the global
 * object stores: one without a value where code may write the key, and (#8781) any other where the object holds it for
 * another realm's sake. The `var`'s home and the property are one binding.
 */
export function varOfRealmGlobalRefusal(
  scripts: readonly ts.SourceFile[],
  sources: readonly ts.SourceFile[],
  repeated: RepeatedGlobals,
  unbacked: readonly string[],
  { stored, live }: GlobalNamesByKey,
): (...unit: Parameters<ReturnType<typeof earlyGlobalVarReads>>) => void {
  const earlyRead = earlyGlobalVarReads(scripts, sources, repeated);
  const bindsStored = ({ text, parent }: ts.Identifier): boolean =>
    live.has(text) || (stored.has(text) && !repeated.has(parent));
  const propertyVar = scripts
    .flatMap(scriptVarEntries)
    .find(({ name }) => unbacked.includes(name.text) || bindsStored(name));
  return (declaration, aborted) => {
    const bare = declaration ? undefined : (scriptVarOfRealmGlobal(sources, repeated) ?? propertyVar)?.name;
    const name = bare ?? earlyRead(declaration, aborted);
    if (!name) return;
    const text = name.getText();
    throw ownRefusal(
      new IrUnsupportedError(
        "type-resolution-unsupported",
        "build",
        `script var '${text}' binds the global's existing ${text}, which this path does not read through it`,
      ),
      name,
    );
  };
}
