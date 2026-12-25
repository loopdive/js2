// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { type NativeStringValueDemands, occurrenceEntries } from "../../src/ir/program/native-string-value-demands.js";

/** The occurrences of a census as rows, to search and compare. */
export const censusRows = (demands: NativeStringValueDemands) =>
  Array.from(occurrenceEntries(demands), ([, row]) => row);
