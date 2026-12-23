// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { FuncHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { BUILTIN_REALM_INITIALIZED, type BuiltinFunctionDefinition } from "./builtin-function-bodies.js";
import { BUILTIN_GUARDED_FLAG } from "./builtin-function-layouts.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import { i32Const as n, localGet as get, localTee as tee } from "./emit-idioms.js";
import { OBJECT_FIELD } from "./object-layouts.js";

/** A fresh global literal has only its private lastIndex. A guarded miss
 * observes no coercion, callback or escaping allocation. */
export function buildRegExpLiteralReplaceProbe(
  d: BuiltinFunctionPrototypeOperands,
  string: number,
  prototype: number,
  replace: number,
  indexOf: FuncHandle,
): BuiltinFunctionDefinition {
  const miss: NeutralInstr = { op: "br_if", depth: 0 };
  const eqz: NeutralInstr = { op: "i32.eqz" };
  return {
    locals: [{ name: "method", type: { kind: "anyref" } }],
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          { op: "global.get", index: d.state },
          n(BUILTIN_REALM_INITIALIZED),
          { op: "i32.ne" },
          miss,
          get(1),
          { op: "value.to_object" },
          tee(3),
          { op: "object.is", type: d.rootTypeIdx },
          eqz,
          miss,
          get(3),
          { op: "object.as", type: d.rootTypeIdx },
          { op: "global.get", index: replace },
          { op: "object.same" },
          eqz,
          miss,
          { op: "global.get", index: prototype },
          { op: "value.to_object" },
          { op: "object.as", type: d.objectTypeIdx },
          { op: "record.get", type: d.objectTypeIdx, field: OBJECT_FIELD.flags },
          n(BUILTIN_GUARDED_FLAG),
          { op: "i32.and" },
          eqz,
          miss,
          get(0),
          { op: "value.to_object" },
          { op: "object.is", type: string },
          eqz,
          miss,
          get(2),
          { op: "value.to_object" },
          { op: "object.is", type: string },
          eqz,
          miss,
          get(0),
          get(2),
          n(0),
          { op: "call", funcIdx: indexOf },
          n(0),
          { op: "i32.lt_s" },
          { op: "return" },
        ],
      },
      n(0),
    ],
  };
}
