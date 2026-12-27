// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10137) The proof behind `src/stdlib/generated/library-facts.ts`, by the audit of #9067. */
import type { SourceSupply } from "../../src/compiler/realm-library-supply.js";
import type { Finding } from "../../src/ir/analysis/object-flow/audit.js";
import { auditFile } from "../npm-globals/audit-source.mts";

/** Stands for the program, which can use all that the library defines. Without a call of it no function counts as used. */
const PROGRAM = "\n__program();";

const isOfHost = (from: readonly string[]): boolean => from.every((each) => each === "host");

/**
 * Whether `library` only adds its own globals and members to the realm. The parts of the web library have no proof: they
 * run each other's functions, and one text of them does not show how.
 */
export function isProvenHarmless({ library, text }: Pick<SourceSupply, "library" | "text">): boolean {
  if (library.isLarge || library.name.startsWith("web-")) return false;
  const holders = ["globalThis", library.holder];
  const supplied = new Set([...library.globals, ...library.members]);
  const isHarmless = (finding: Finding): boolean =>
    finding.kind === "use" ||
    (finding.kind === "change" &&
      supplied.has(finding.key ?? "") &&
      isOfHost(finding.of.from) &&
      finding.of.builtIns.every((path) => holders.includes(path)));
  const { findings, gaveAway } = auditFile(text + PROGRAM);
  return gaveAway === undefined && findings.every(isHarmless);
}
