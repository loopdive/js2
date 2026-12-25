// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9606 — the locale methods of dates that need the data of Intl, in a compiled program.
import { it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const CODE = String.raw`var parts = [];
parts.push(new Date(0).toLocaleDateString("en-US", { month: "long", timeZone: "UTC" }));
parts.push(new Date(0).toLocaleTimeString("en-US", { timeStyle: "short", timeZone: "UTC" }));
parts.push(new Date(0).toLocaleString("en-US", { hour12: false, timeZone: "UTC" }), new Date(NaN).toLocaleString("en", {}));
try { new Date(0).toLocaleTimeString("en", { dateStyle: "short" }); } catch (e) { parts.push(e.name); }
var out = parts.join("|");`;

it("answer as node does", () => agreesWithNode(CODE, false, runnerOptions()), 240_000);
