// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { RepeatedGlobals } from "../../shared/var-declaration-lists.js";
import type { ts } from "../../ts-api.js";
import { ownRefusal } from "../control-flow/abort-bodies.js";
import { IrUnsupportedError } from "../outcomes.js";
import { scriptVarEntries } from "../realm-library/demand.js";
import { type GlobalNamesByKey, scriptVarOfRealmGlobal } from "./builtin-global-binding.js";
import { earlyGlobalVarReads } from "./early-global-var-read.js";

/**
 * Refuses by the name of a script `var` that binds a global of the realm, whose home and whose property are one binding:
 * - (#7354 G1) a bare one the realm serves, which the top level owns;
 * - (#8718) one a function reads early, which that function owns;
 * - (#8373) one of a name in `unbacked`, the libraries' globals where no script variable is a property;
 * - (#8679) one without a value of a built-in the global object stores for a key code may write;
 * - (#9588) one with a value of a `contested` name, which the object stores for another realm's sake.
 */
export function varOfRealmGlobalRefusal(
  scripts: readonly ts.SourceFile[],
  sources: readonly ts.SourceFile[],
  repeated: RepeatedGlobals,
  unbacked: readonly string[],
  { live, contested }: GlobalNamesByKey,
): (...unit: Parameters<ReturnType<typeof earlyGlobalVarReads>>) => void {
  const earlyRead = earlyGlobalVarReads(scripts, sources, repeated);
  const bindsStored = ({ text, parent }: ts.Identifier): boolean =>
    live.has(text) || (contested.has(text) && !repeated.has(parent));
  const topLevelName = (): ts.BindingName | undefined =>
    scriptVarOfRealmGlobal(sources, repeated)?.name ??
    scripts.flatMap(scriptVarEntries).find(({ name }) => unbacked.includes(name.text) || bindsStored(name))?.name;
  // The top level of every source asks for it, on the native dynamic lane.
  let topLevel: { readonly name: ts.BindingName | undefined } | undefined;
  return (declaration, aborted) => {
    const refused = declaration ? undefined : (topLevel ??= { name: topLevelName() }).name;
    const name = refused ?? earlyRead(declaration, aborted);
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
