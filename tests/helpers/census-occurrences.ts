// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  type NativeStringValueBuffer,
  type NativeStringValueDemands,
  occurrenceRows,
} from "../../src/ir/program/native-string-value-demands.js";

/** The occurrences of a census as an array, to search and compare. */
export const censusRows = (demands: NativeStringValueDemands) => [...occurrenceRows(demands)];

/** The buffers of a census as plain rows. */
export const censusBuffers = ({ buffers }: NativeStringValueDemands): NativeStringValueBuffer[] =>
  [...buffers].map(({ ownerUnitId, view, root, path, instructions }) => ({
    ownerUnitId,
    view,
    root,
    path,
    instructions,
  }));
