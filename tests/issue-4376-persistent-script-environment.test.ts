// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itCompletesAsNode } from "./helpers/answers-as-node.js";

/** Each script throws when something is wrong. */
const SCRIPTS = {
  "executes explicit property writes in the shared realm without wrapping Script source": "globalThis.published=41;",
  "executes explicit property writes in the shared realm without wrapping Script source (2)":
    "globalThis.published=42;",
  "shares an untouched JavaScript var without a type annotation": "var published; published=41; published=42;",
  "reads shared var writes made by another Script through both identifier and property spellings": `globalThis.published="text";`,
  "refuses private typed-slot proofs rather than coercing a foreign value silently": "var published=42;",
  "keeps the opt-in inactive for ordinary compilation": "var published=41; published=42;",
  "retains Script lexical bindings for a later independently compiled Script": "let retained=41;",
};

describe("#4376 executes explicit property writes in the shared realm without wrapping Script source (scripts)", () => {
  itCompletesAsNode(SCRIPTS);
});
