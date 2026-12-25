// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9606 — the locale methods of texts that need the data of Intl, in a compiled program.
import { it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const CODE = String.raw`var parts = [];
parts.push(["z", "ä", "a", "Z", "résumé", "resume"].sort((a, b) => a.localeCompare(b)).join());
parts.push("a".localeCompare("Á", "en", { sensitivity: "base" }), "a10".localeCompare("a9", "en", { numeric: true }));
parts.push("iı".toLocaleUpperCase("tr"), "Iİ".toLocaleLowerCase(["az"]), "J\u0300".toLocaleLowerCase("lt"), "ß".toLocaleUpperCase("de"));
try { "a".toLocaleUpperCase("no locale"); } catch (e) { parts.push(e.name); }
var out = parts.join("|");`;

it("answer as node does", () => agreesWithNode(CODE, false, runnerOptions()), 240_000);
