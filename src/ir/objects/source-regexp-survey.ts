// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// What a Prepared program's source matches by a RegExp, and the families its answers need (`programObjects`).
import type { ts } from "../../ts-api.js";
import { REGEXP_EXEC_METHOD, STRING_MATCH_METHOD } from "../../runtime/contracts/native-realm-catalog.js";
import { parseRegExpLiteralText } from "../../shared/regexp-static.js";
import type { RealmFamily } from "../program/builtin-prototype-keys.js";
import { holdsRegExpExec, type RegExpMatchPart } from "../program/dynamic-value-kinds.js";

export function regExpSurvey() {
  const regexpUnbuiltMatchParts = new Set<RegExpMatchPart>();
  let namesStringMethod = false;
  let needsMatchArray = false;
  return {
    regexpUnbuiltMatchParts,
    /** The realm's exec result still lacks the match indices requested by a literal's d flag. */
    noteLiteral({ text }: ts.RegularExpressionLiteral) {
      if (parseRegExpLiteralText(text).flags.includes("d")) regexpUnbuiltMatchParts.add("indices");
    },
    noteName(name: string) {
      namesStringMethod ||= name === STRING_MATCH_METHOD || name === "search";
      needsMatchArray ||= namesStringMethod || name === REGEXP_EXEC_METHOD;
    },
    reserve(realmFamilies: Set<RealmFamily>, holdsStringMethods: boolean) {
      // Both match and search construct a RegExp when the argument has no corresponding symbol method.
      if (namesStringMethod && holdsStringMethods) realmFamilies.add("regexp");
      // RegExpBuiltinExec creates an Array for a successful exec, match or search.
      if (needsMatchArray && holdsRegExpExec({ realmFamilies, regexpUnbuiltMatchParts })) realmFamilies.add("array");
    },
  };
}
