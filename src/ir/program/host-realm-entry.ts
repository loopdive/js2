// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr } from "../core/nodes.js";
import { realmCall } from "./dynamic-realm-calls.js";

/**
 * (#8781) The Test262 host's private entry for a new realm's global object, a name no program binds: `$262.createRealm`
 * calls it (`scripts/test262-fyi-runtime.js`) as `$262.detachArrayBuffer` calls `__js2wasm_detach_array_buffer`. The
 * front end writes its call as the helper call of the same name on the count of realms the Script makes
 * (`realm/realm-entry.ts`).
 */
export const CREATE_REALM_ENTRY = "__js2wasm_create_realm";

type Call = Extract<IrInstr, { kind: "call" }>;

/** The legalized helper call `__js2wasm_create_realm(count)`: `js.object.create-realm`, the count its selector. */
export const hostCreateRealm = (_: unknown, instr: Call): IrInstr[] => [
  realmCall("js.object.create-realm", instr.args, instr.result),
];
