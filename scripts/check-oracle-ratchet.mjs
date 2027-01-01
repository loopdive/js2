#!/usr/bin/env node
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#1930) New code on the IR path asks the type oracle (src/checker/oracle.ts), not TypeScript's checker.
import { runNetGrowthGate } from "./lib/net-growth-gate.mjs";

runNetGrowthGate({
  name: "oracle-ratchet",
  folders: ["src/ir/", "src/ir-option/", "src/compiler/", "src/shared/", "src/frontend/", "src/backend/", "packages/"],
  patterns: new Map([["getTypeAtLocation", /\bgetTypeAtLocation\s*\(/g]]),
  advice: "Ask the type oracle of src/checker/oracle.ts instead of TypeScript's checker.",
});
