// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10577) Asks whether the functions of `Object`, such as `Object.keys`, are those of the language whenever code runs. */
import { Audit, type Finding, GLOBAL_OBJECT, UNSPELLED_KEY } from "./audit.js";

/** The names of a global through which a store reaches `Object`. */
const LEADS_TO_OBJECT: readonly (string | undefined)[] = ["Object", "__proto__", UNSPELLED_KEY, undefined];

export class ObjectStaticsAudit extends Audit {
  /** The types of the same program follow them, too, and rely on what they find. */
  override readonly followsTexts = true;

  /** Any code can change `Object`. (#10719) The store of another global by its name does not. */
  protected override answers(finding: Finding): boolean {
    if (finding.kind !== "change") return finding.kind === "code" || finding.kind === "pass";
    const { of, key } = finding;
    const isGlobal = of.from.length === 0 && of.builtIns.every((path) => path === GLOBAL_OBJECT);
    return !isGlobal || LEADS_TO_OBJECT.includes(key);
  }
}
