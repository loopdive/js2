// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { INTEGER_BIAS } from "../../src/shared/contracts/integer-bias.js";

/** `wat` without the additions of f64 that belong to a ToInt32, so any that is left is one of the program (#9313). */
export const withoutConversionAdditions = (wat: string): string =>
  wat.replace(new RegExp(`f64\\.const ${INTEGER_BIAS}\\s+f64\\.add`, "g"), "");
