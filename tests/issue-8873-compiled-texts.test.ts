// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8873 — the objects for texts of `Intl` in a compiled program.
import { it } from "vitest";
import { intlAgreesWithNode } from "./helpers/intl-agreement.js";

const ANSWERS = `
parts.push(["z", "ä", "a", "Z", "résumé", "resume"].sort(new Intl.Collator("en").compare));
parts.push(new Intl.Collator("en", { sensitivity: "base" }).compare("a", "Á"));
parts.push(new Intl.Collator("en", { numeric: true }).compare("a10", "a9"));
parts.push(new Intl.ListFormat("en").format(["a", "b", "c"]));
parts.push(new Intl.DisplayNames("en", { type: "region" }).of("DE"));
parts.push(new Intl.DisplayNames("en", { type: "region", style: "narrow" }).of("US"));`;

it(
  "have the answers and the descriptors of node",
  () => intlAgreesWithNode(["Collator", "DisplayNames", "ListFormat"], ANSWERS),
  480_000,
);
