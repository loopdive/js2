// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7172) Objects whose content no code can ask for, which node reads from its engine. It writes the state of a promise;
 * here the text says that it is not known.
 */
import { classPrefix } from "./class-name.js";
import { KINDS } from "./printer.js";

KINDS.push(({ name, tag, shape }) => {
  if (tag !== "Promise" && tag !== "WeakMap" && tag !== "WeakSet") return false;
  shape.open = `${classPrefix(name, tag, tag)}{`;
  shape.entries = () => [tag === "Promise" ? "<state unknown>" : "<items unknown>"];
  return true;
});
