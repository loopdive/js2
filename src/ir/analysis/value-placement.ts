// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { scheduleBlocks } from "./emission-schedule.js";
import { verifyEmissionSchedule } from "./emission-schedule-check.js";
import { splitDeepTrees, stackifyMovableNestedValues } from "./nested-stackification.js";
import { ValuePlaces } from "./value-places.js";
import { NONE } from "../packed/packed-function.js";
import type { IrFunction, IrValueId } from "../core/nodes.js";
import { IrInvariantError } from "../../shared/contracts/ir-preparation-errors.js";
import { readingOf } from "../packed/reading.js";

/** (#9921) Where the code writer computes each value of `func`, so that nothing in the program sees a difference. */
export function placeValues(func: IrFunction) {
  const places = scheduleValues(func);
  const { packed, place, definition } = places;
  return {
    packed,
    place,
    definitionOf(v: IrValueId) {
      const row = definition[v] ?? NONE;
      return row === NONE ? undefined : packed.sources[row];
    },
    isDropped: (value: IrValueId) => places.isDropped(definition[value]!, value),
  };
}

function scheduleValues(func: IrFunction): ValuePlaces {
  const places = new ValuePlaces(readingOf(func), func.name);
  for (const schedule of scheduleBlocks(places)) {
    const violations = verifyEmissionSchedule(places.packed, places.effects, schedule);
    if (violations.length === 0) continue;
    throw new IrInvariantError(
      "verifier-failure",
      "verify",
      `emission-schedule verify: ${violations[0]!.reason}` +
        (violations.length > 1 ? ` (+${violations.length - 1} more)` : "") +
        ` in ${func.name} [#2134]`,
    );
  }
  stackifyMovableNestedValues(places);
  splitDeepTrees(places);
  return places;
}
