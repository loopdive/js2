// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — the global `Temporal`, which only a program that names it gets.
import { defineMember } from "../shared/define-member.js";
import { Temporal } from "./index.js";

defineMember(globalThis, "Temporal", Temporal);
