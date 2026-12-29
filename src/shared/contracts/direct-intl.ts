// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { VALUE_BRIDGE_PREFIX } from "./value-bridge-abi.js";

export const INTL_HOST = { capabilityId: "direct-intl", providerId: "embedder", module: "env" } as const;
export const INTL_EXCHANGE = "js.object.intl";
export const INTL_CALL = VALUE_BRIDGE_PREFIX + "intl";
export const INTL_METHOD = {
  NumberFormat: "Intl_NumberFormat_format",
  DateTimeFormat: "Intl_DateTimeFormat_format",
  Collator: "Intl_Collator_compare",
} as const;
export type IntlKind = keyof typeof INTL_METHOD;
const create = { params: ["externref"], results: ["externref"] } as const;
const format = { params: ["externref", "f64"], results: ["externref"] } as const;
export const INTL_IMPORTS = {
  Intl_NumberFormat: create,
  Intl_DateTimeFormat: create,
  Intl_Collator: create,
  Intl_NumberFormat_format: format,
  Intl_DateTimeFormat_format: format,
  Intl_Collator_compare: { params: ["externref", "externref", "externref"], results: ["i32"] },
} as const;
// Each declaration has a constructor and a method. The left operand of
// compare is saved only after both argument expressions have run.
export const saveLeft = -1;
export const createAt = (index: number) => index * 2;
export const invokeAt = (index: number) => index * 2 + 1;
