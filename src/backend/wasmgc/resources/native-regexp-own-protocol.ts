// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9204) The RegExp probes (`regexp-test-probe.ts`) in a realm: their operands and bodies. */
import {
  REGEXP_EXEC_ID,
  REGEXP_PROTOTYPE_ID,
  REGEXP_TEST_ID,
} from "../../../runtime/contracts/native-realm-catalog.js";
import {
  buildOwnRegExpMethod,
  buildRegExpStart,
  buildRegExpTestProbe,
} from "../../../runtime/wasmgc/values/regexp-test-probe.js";
import type { NeutralFunction, NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";
import { nativeBuiltinFunctionOperands, nativeBuiltinFunctionSingletonBindings } from "./native-builtin-functions.js";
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
function regExpStart(
  deps: NativeSourceObjectDependencies,
  tx: PhysicalModuleReservations,
  key: (text: string) => readonly NeutralInstr[],
) {
  const protocol = ownRegExpProtocol(deps, tx);
  const stringType = deps.flatten.stringPack.layout.anyStrTypeIdx;
  return protocol && { ...protocol, stringType, lastIndex: key("lastIndex") };
}

/** A probe that never answers, for a realm that does not hold the protocol. */
const noAnswer = (): NeutralFunction => ({ locals: [], body: [{ op: "i32.const", value: -1 }] });

export function regExpTestBody(isPlain: boolean, ...operands: Parameters<typeof regExpStart>): NeutralFunction {
  const [{ regexpMatch }] = operands;
  const start = regExpStart(...operands);
  if (!start || !regexpMatch?.match) return noAnswer();
  return buildRegExpTestProbe({ ...start, isPlain, match: regexpMatch.match.handle, indexed: regexpMatch.indexed });
}

export function regExpStartBody(...operands: Parameters<typeof regExpStart>): NeutralFunction {
  const start = regExpStart(...operands);
  return start ? buildRegExpStart(start) : noAnswer();
}

export function ownRegExpMethodBody(
  deps: NativeSourceObjectDependencies,
  tx: PhysicalModuleReservations,
): NeutralFunction {
  const protocol = ownRegExpProtocol(deps, tx);
  if (!protocol) return { locals: [], body: [{ op: "value.null" }] };
  const singleton = nativeBuiltinFunctionSingletonBindings(tx, deps.kernel);
  return buildOwnRegExpMethod(protocol, [
    tx.physicalIndex(singleton(REGEXP_TEST_ID).singleton),
    tx.physicalIndex(singleton(REGEXP_EXEC_ID).singleton),
  ]);
}
