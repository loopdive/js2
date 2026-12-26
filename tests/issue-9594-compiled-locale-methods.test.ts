// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9594 — methods with a locale in compiled programs that do not name Intl.
import { it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 600_000;

it.each([
  `var out = ["10".localeCompare("9", undefined, { numeric: true }), "a".localeCompare("B", "en")].join();`,
  `var out = ["i".toLocaleUpperCase("tr"), "I".toLocaleLowerCase("az"), "ß".toLocaleUpperCase("de")].join();`,
  `var out = [(1234.5).toLocaleString("de-DE"), (1234.5).toLocaleString("en-US", { maximumFractionDigits: 0 })].join();`,
])("%s", { timeout: SLOW }, (code) => agreesWithNode(code, false, runnerOptions()));
