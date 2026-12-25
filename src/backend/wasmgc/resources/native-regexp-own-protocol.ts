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

const METHOD_IDS = { test: REGEXP_TEST_ID, exec: REGEXP_EXEC_ID };

/** What tells that these methods of a RegExp are the realm's; `undefined` where the realm does not hold them. */
export function ownRegExpProtocol(
  { kernel, regexp }: NativeSourceObjectDependencies,
  tx: PhysicalModuleReservations,
  methods: readonly (keyof typeof METHOD_IDS)[] = ["test", "exec"],
) {
  const operands = nativeBuiltinFunctionOperands(tx, kernel);
  const prototype = operands.objects.find(({ id, guarded }) => id === REGEXP_PROTOTYPE_ID && guarded);
  const holds = (method: keyof typeof METHOD_IDS) =>
    prototype?.properties.some(
      ({ key, value }) => key === method && value.kind === "intrinsic" && value.id === METHOD_IDS[method],
    );
  if (!regexp || !prototype || !methods.every(holds)) return;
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
