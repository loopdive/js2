// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9606 — the locale methods of numbers that need the data of Intl, in a compiled program.
import { it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const CODE = String.raw`var parts = [];
parts.push((0.256).toLocaleString("en", { style: "percent" }), 1234n.toLocaleString("en", { minimumFractionDigits: 1 }));
parts.push([1.5, null, 2].toLocaleString("en", { minimumFractionDigits: 2 }));
parts.push(new Uint8Array([3, 4]).toLocaleString("en", { minimumFractionDigits: 1 }));
parts.push(Number.prototype.toLocaleString.call(new Number(1e6)));
try { Number.prototype.toLocaleString.call("5"); } catch (e) { parts.push(e.name); }
try { (5).toLocaleString("no locale"); } catch (e) { parts.push(e.name); }
var out = parts.join("|");`;

it("answer as node does", () => agreesWithNode(CODE, false, runnerOptions()), 240_000);
