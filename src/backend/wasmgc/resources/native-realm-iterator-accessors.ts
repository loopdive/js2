// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8358) The getters of %IteratorPrototype%'s accessors (§27.1.4.1.1, §27.1.4.14.1), in `native-realm-species.ts`'
 * shape: `constructor` answers %Iterator% and @@toStringTag "Iterator", whatever their `this` is. Each is the
 * algorithm its kernel entry calls (`NativeBuiltinFunctionDependencies.algorithms`).
 */
import { ITERATOR_ID, iteratorAccessorId } from "../../../shared/contracts/iterator-members.js";
import type { PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";
import {
  nativeBuiltinFunctionOperands,
  nativeBuiltinFunctionSingletonBindings,
  type NativeBuiltinFunctionReservations,
} from "./native-builtin-functions.js";

const EXT = { kind: "externref" } as const;
const CONSTRUCTOR_GETTER_ID = iteratorAccessorId("get", "constructor");
const TAG_GETTER_ID = iteratorAccessorId("get", "Symbol.toStringTag");

/** The two getters, reserved where the realm of `intrinsics` holds them (both, or neither). */
export function reserveNativeRealmIteratorAccessors(
  tx: PhysicalModuleReservations,
  key: string,
  intrinsics: readonly string[],
) {
  if (!intrinsics.includes(CONSTRUCTOR_GETTER_ID)) return undefined;
  const reserve = (name: string) =>
    tx.reserveFunction(`${key}:iterator-${name}`, `__realm_iterator_${name}`, { params: [EXT], results: [EXT] });
  const [ctor, tag] = [reserve("constructor"), reserve("tag")];
  return Object.freeze({
    algorithms: Object.freeze({ [CONSTRUCTOR_GETTER_ID]: ctor, [TAG_GETTER_ID]: tag }),
    functions: Object.freeze([ctor, tag]),
    fill(kernel: NativeBuiltinFunctionReservations): void {
      const { getter } = nativeBuiltinFunctionSingletonBindings(tx, kernel)(ITERATOR_ID);
      tx.fillFunction(ctor, { locals: [], body: [{ op: "call", funcIdx: getter.handle }] });
      const text = nativeBuiltinFunctionOperands(tx, kernel).text("Iterator");
      tx.fillFunction(tag, { locals: [], body: [...text] });
    },
  });
}
