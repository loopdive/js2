// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The functions through which boxes call each other.
 *
 * An exception that leaves a box is a mistake or an attack, because a box answers with a message when its code throws.
 * If it went on to the next box, that box would stop halfway without its `catch` and `finally`, and the one behind it
 * could catch the exception and call again. So it stops the whole call here: no Wasm code can catch a trap.
 */

import { emitBinary } from "../emit/binary.js";
import { createEmptyModule, type Instr } from "../ir/types.js";

export interface BridgedFunction {
  module: string;
  name: string;
}

export const BRIDGE = "js2-isolate/bridge";

export const bridged = ({ module, name }: BridgedFunction): BridgedFunction => ({
  module: BRIDGE,
  name: `${name} of ${module}`,
});

export function bridgeModule(functions: readonly BridgedFunction[]): Uint8Array {
  const module = createEmptyModule();
  module.types.push({ kind: "func", name: "call", params: [], results: [] });
  for (const { module: from, name } of functions) {
    module.imports.push({ module: from, name, desc: { kind: "func", typeIdx: 0 } });
  }
  functions.forEach((target, index) => {
    const { name } = bridged(target);
    module.functions.push({ name, typeIdx: 0, locals: [], body: stopOnException(index), exported: true });
    module.exports.push({ name, desc: { kind: "func", index: functions.length + index } });
  });
  return emitBinary(module);
}

function stopOnException(funcIdx: number): Instr[] {
  const attempt: Instr = {
    op: "try_table",
    blockType: { kind: "empty" },
    catches: [{ kind: "catch_all", depth: 0 }],
    body: [{ op: "call", funcIdx }],
  };
  return [{ op: "block", blockType: { kind: "empty" }, body: [attempt, { op: "return" }] }, { op: "unreachable" }];
}
