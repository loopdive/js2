// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { builtinDocs } from "../../../stdlib/generated/python-builtin-docs.js";
import type { Evaluator } from "./evaluator.js";
import { NONE, str, type Value } from "./values.js";

/** Only the original intrinsic can supply metadata, even after rebinding builtins. */
export function builtinMetadata(run: Evaluator, owner: Value | undefined, name: "__doc__" | "__text_signature__") {
  if (owner?.kind !== "class" && owner?.kind !== "builtin") return undefined;
  if (run.builtins.get(owner.name) !== owner) return undefined;
  const entry = builtinDocs.get(owner.name);
  if (!entry) return undefined;
  const text = entry[name === "__doc__" ? 0 : 1];
  return text === null ? NONE : str(text);
}
