// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { commonJsWrapper } from "../../../src/node/commonjs/commonjs-wrapper.ts";
import { own } from "../../../src/node/library/library-text.ts";
import type { NodeLibrary } from "../lib/lib-source.mts";
import { sourceFacts, type SourceFacts } from "./source-facts.mts";

export function isFileRequest(name: string) {
  return name === "." || name === ".." || name.startsWith("./") || name.startsWith("../") || name.startsWith("/");
}

export function readsWrittenModule(facts: SourceFacts): boolean {
  if (!facts.writes.size) return false;
  return (
    facts.computedLookup ||
    facts.lookups.size > 0 ||
    facts.references.some((ref) => ref.computed || (ref.required && isFileRequest(ref.specifier)))
  );
}

function factory(text: string) {
  const wrapper = commonJsWrapper(text);
  if (!wrapper) return;
  const { body, code } = wrapper;
  const facts = sourceFacts("written.cjs", body);
  if (facts.unverified.size || facts.esModule || facts.references.some((ref) => !ref.required)) return;
  return code;
}

export function writtenModules(library: NodeLibrary, writes: ReadonlySet<string>) {
  const entries: string[] = [];
  for (const text of writes) {
    const code = factory(text);
    if (code) entries.push(`[${JSON.stringify(text)}]:${code}`);
  }
  if (entries.length)
    return `${own(library, "written-modules")}({ __proto__: null, ${entries.join(",")} }, ${own(library, "written-fs")})`;
}
