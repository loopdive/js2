// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10122) The module behind `shared-bytes.ts`: one function for each name, and the memory from the host. */
import { emitBinary } from "../emit/binary.js";
import { createEmptyModule } from "../ir/types.js";
import { sharedBytesBodies } from "../runtime/platform/shared-bytes/shared-bytes-bodies.js";
import {
  SHARED_BYTES,
  SHARED_BYTES_IMPORT,
  SHARED_BYTES_MEMORY,
  SHARED_BYTES_PAGES,
  type SharedBytesFunction,
} from "../shared/contracts/shared-bytes.js";
import { call } from "../wasm/model/instruction-builders.js";
import type { ValType } from "../wasm/model/instructions.js";

const typeOf = (kind: "i32" | "i64" | "f64"): ValType => ({ kind });

/** The bytes of the module. They are the same for all programs. */
export function sharedBytesModule(): Uint8Array {
  const module = createEmptyModule();
  module.imports.push({
    module: SHARED_BYTES_IMPORT,
    name: SHARED_BYTES_MEMORY,
    desc: { kind: "memory", min: 1, max: SHARED_BYTES_PAGES, shared: true },
  });
  module.globals.push({ name: "mailbox", type: { kind: "i32" }, mutable: true, init: [{ op: "i32.const", value: 0 }] });
  const names = Object.keys(SHARED_BYTES) as SharedBytesFunction[];
  const bodies = sharedBytesBodies((name) => call(names.indexOf(name)));
  names.forEach((name, index) => {
    const { params, results } = SHARED_BYTES[name];
    const { locals = [], body } = bodies[name];
    module.types.push({ kind: "func", name, params: params.map(typeOf), results: results.map(typeOf) });
    module.functions.push({
      name,
      typeIdx: index,
      locals: locals.map((type, at) => ({ name: `local${at}`, type })),
      body,
      exported: true,
    });
    module.exports.push({ name, desc: { kind: "func", index } });
  });
  return emitBinary(module);
}
