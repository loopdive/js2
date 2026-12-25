// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8873 — a compiled program that uses objects of `Intl`, against node.
import { agreesWithNode, runnerOptions } from "./prepared-node-agreement.js";

/** The names of `types` have the descriptors of node, and `answers`, which pushes texts to `parts`, its texts. */
export const intlAgreesWithNode = (types: readonly string[], answers: string): Promise<void> =>
  agreesWithNode(
    `
var types = [${types.map((name) => `Intl.${name}`).join(", ")}], parts = [typeof Intl];
for (var i = 0; i < types.length; i++) {
  var C = types[i], proto = Object.getOwnPropertyDescriptor(C, "prototype");
  parts.push(C.name, C.length, proto.writable, proto.enumerable, proto.configurable, C.prototype.constructor === C,
    Object.prototype.toString.call(C.prototype), Object.keys(C.prototype).length);
}
${answers}
var out = parts.join("|");`,
    false,
    runnerOptions(),
  );
