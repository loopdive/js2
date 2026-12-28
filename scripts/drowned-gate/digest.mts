// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { createHash } from "node:crypto";
import { whole } from "../../website/demos/drowned-gate/kit.js";

/** Tells whether a committed module still belongs to its source. */
export const digestOf = (piece: string): string => createHash("sha256").update(whole(piece).source).digest("hex");
