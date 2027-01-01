#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#2108) JavaScript's conversions (ToString, ToNumber, ToPrimitive, ToBoolean, equality) have one implementation each,
// in the runtime. Code of the IR path uses the instructions and runtime operations for them. A new mention of one of
// their runtime functions is the start of a second implementation.
import { runNetGrowthGate } from "./lib/net-growth-gate.mjs";

const CONVERSIONS = ["number_toString", "__to_primitive", "__str_to_number", "__unbox_number", "__is_truthy"];

runNetGrowthGate({
  name: "coercion-sites",
  folders: ["src/ir/", "src/frontend/", "src/backend/", "packages/"],
  patterns: new Map(CONVERSIONS.map((name) => [name, new RegExp(`"${name}"`, "g")])),
  advice: "Use the IR's instruction or runtime operation for the conversion.",
});
