// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";
import type { NativeRealmReservations } from "./native-realm.js";
import { type CellKernel, cellSlots } from "./realm-cells.js";
import type { StringMethodSlots } from "./string-method-cells.js";

/** (#9614) The methods of texts, of a program that reads some of them by name. */
export function stringMethodSlots(
  tx: PhysicalModuleReservations,
  { strings }: NativeRealmReservations,
  kernel: CellKernel,
  helper: (name: "js.object.try-read-string-prototype-data") => number | undefined,
): StringMethodSlots | undefined {
  const read = helper("js.object.try-read-string-prototype-data");
  const cells = cellSlots(tx, kernel, "%String.prototype%");
  if (read === undefined || !cells) return undefined;
  const { anyStrTypeIdx: text, hashedStrTypeIdx: hashedString } = strings.strings.layout;
  return { ...cells, read, text, hashedString };
}
