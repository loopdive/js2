// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8873 — DateTimeFormat of `Intl` in a compiled program.
import { it } from "vitest";
import { intlAgreesWithNode } from "./helpers/intl-agreement.js";

const ANSWERS = `
var date = { timeZone: "America/New_York", dateStyle: "full", timeStyle: "long" };
parts.push(new Intl.DateTimeFormat("en", date).format(1.9e12));
parts.push(new Intl.DateTimeFormat("en", { timeZone: "Europe/Berlin", hour: "numeric", hour12: false }).format(0));
parts.push(new Intl.DateTimeFormat("en", { timeZone: "UTC", month: "short", day: "numeric" }).formatRange(0, 1e10));`;

it("have the answers and the descriptors of node", () => intlAgreesWithNode(["DateTimeFormat"], ANSWERS), 480_000);
