// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9204) The operands of the RegExp probes (`regexp-test-probe.ts`) in a realm. */
import {
  REGEXP_EXEC_ID,
  REGEXP_PROTOTYPE_ID,
  REGEXP_TEST_ID,
} from "../../../runtime/contracts/native-realm-catalog.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";
import { nativeBuiltinFunctionOperands } from "./native-builtin-functions.js";
import type { NativeSourceObjectDependencies } from "./native-source-objects.js";

/** What tells that a RegExp's `test` and `exec` are the realm's; `undefined` where the realm does not hold both. */
export function ownRegExpProtocol({ kernel, regexp }: NativeSourceObjectDependencies, tx: PhysicalModuleReservations) {
  const operands = nativeBuiltinFunctionOperands(tx, kernel);
  const prototype = operands.objects.find(({ id, guarded }) => id === REGEXP_PROTOTYPE_ID && guarded);
  const holds = (key: string, id: string) =>
    prototype?.properties.some(
      (property) => property.key === key && property.value.kind === "intrinsic" && property.value.id === id,
    );
  if (!regexp || !prototype || !holds("test", REGEXP_TEST_ID) || !holds("exec", REGEXP_EXEC_ID)) return;
  return { ...operands, regexpType: regexp.carrier.typeIndex, regexpPrototype: prototype.global };
}
/** {@link ownRegExpProtocol} with what finds where a search begins. */
export function regExpStart(
  deps: NativeSourceObjectDependencies,
  tx: PhysicalModuleReservations,
  key: (text: string) => readonly NeutralInstr[],
) {
  const protocol = ownRegExpProtocol(deps, tx);
  const stringType = deps.flatten.stringPack.layout.anyStrTypeIdx;
  return protocol && { ...protocol, stringType, lastIndex: key("lastIndex") };
}
