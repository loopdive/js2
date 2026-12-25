// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9314) Lets whoever runs a module with linear memory read and write a string's code units there: the module exports
 * its memory and tells their address. That takes no import, so it works for any embedder.
 */
import { JS_STRING } from "../../shared/contracts/quickjs-layout.js";
import { TEXT_MEMORY, UNITS_ADDRESS } from "../../shared/contracts/text-copy-abi.js";
import { VALUE_BRIDGE_PREFIX } from "../../shared/contracts/value-bridge-abi.js";
import type { PhysicalModuleStorage } from "../../wasm/physical/module-reservations.js";
import { isDropped } from "../../wasm/physical/started-module.js";
import { contractPosition, replaceBody } from "./host-functions.js";

/** `program`, lowered to linear memory, with the addresses it was asked for; any other program stays closed. */
export function withTextMemory<M extends PhysicalModuleStorage>(program: M): M {
  const at = contractPosition(program, UNITS_ADDRESS);
  if (at === undefined || isDropped(program.functions[at]!)) return program;
  const name = VALUE_BRIDGE_PREFIX + TEXT_MEMORY;
  const module = {
    ...program,
    functions: [...program.functions],
    exports: [...program.exports, { name, desc: { kind: "memory", index: 0 } } as const],
  };
  replaceBody(module, at, {
    locals: [],
    body: [
      { op: "local.get", index: 0 },
      { op: "i32.const", value: JS_STRING.size },
      { op: "i32.add" },
      { op: "local.get", index: 1 },
      { op: "i32.const", value: 1 },
      { op: "i32.shl" },
      { op: "i32.add" },
      { op: "f64.convert_i32_u" },
    ],
  });
  return module;
}
