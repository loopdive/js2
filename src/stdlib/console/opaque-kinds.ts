// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7172) Objects whose content no code can ask for, which node reads from its engine. It writes the state of a promise;
 * here the text says that it is not known.
 */
import { classPrefix } from "./class-prefix.js";
import { KINDS } from "./printer.js";

const TAGS = ["Promise", "WeakMap", "WeakSet", "Map Iterator", "Set Iterator"];

KINDS.push(({ name, tag, shape }) => {
  if (!TAGS.includes(tag)) return false;
  shape.open = tag.endsWith("Iterator") ? `[${tag}] {` : `${classPrefix(name, tag, tag)}{`;
  shape.entries = () => [tag === "Promise" ? "<state unknown>" : "<items unknown>"];
  return true;
});
