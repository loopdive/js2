// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10137) The proof behind `src/stdlib/generated/library-facts.ts`, by the audit of #9067. */
import { LIBRARY_GLOBALS } from "../../src/compiler/global-libraries.js";
import type { SourceSupply } from "../../src/compiler/realm-library-supply.js";
import type { Finding } from "../../src/ir/analysis/object-flow/audit.js";
import { engineProperty } from "../../src/ir/analysis/object-flow/engine-properties.js";
import { auditWhile } from "../npm-globals/audit-source.mts";

/**
 * A global of the language, of a library, or of the compiler. Any other is a function of a text that this one is joined
 * to (`joinWebLibrary`), and what the two do to each other shows in neither.
 */
const isGlobal = (name: string): boolean =>
  engineProperty("", name) !== undefined || LIBRARY_GLOBALS.has(name) || name.startsWith("__");

/**
 * Whether `library` only adds its globals and members to the realm (`leavesBuiltIns`). A program stands behind its text
 * that gets each of them and stores something there, which runs their accessors.
 */
export function leavesBuiltIns({ library, text }: Pick<SourceSupply, "library" | "text">): boolean {
  const { globals, members, holder, isLarge } = library;
  const supplied = [...globals, ...members];
  if (isLarge || supplied.length === 0) return false;
  const places = [
    ...globals.map((name) => `globalThis.${name}`),
    ...members.map((name) => (holder ? `${holder}.${name}` : name)),
  ];
  const program = places.map((place) => `\n__program(${place}); ${place} = __program();`).join("");
  const isHarmless = (finding: Finding): boolean => {
    if (finding.kind === "use") return isGlobal(finding.name);
    if (finding.kind !== "change" || !supplied.includes(finding.key ?? "")) return false;
    const { builtIns, from } = finding.of;
    return builtIns.every((path) => path === "globalThis" || path === holder) && from.every((each) => each === "host");
  };
  const areHarmless = (findings: readonly Finding[]): boolean => findings.every(isHarmless);
  const audited = auditWhile(areHarmless, text + program);
  return audited !== undefined && audited.gaveAway === undefined && areHarmless(audited.findings);
}
