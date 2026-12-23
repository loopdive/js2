// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8843 — the algorithms "Add Likely Subtags" and "Remove Likely Subtags" of UTS 35.
import { sliceText } from "../temporal/intrinsics.js";
import type { BaseSubtags } from "./language-id.js";
import { LIKELY_SUBTAGS } from "./locale-data.js";
import { positionOf } from "./intrinsics.js";
import { lookup } from "./table.js";

/** The most specific entry of the table for the subtags, or the empty text. */
function likelyTag(language: string, script: string, region: string): string {
  return (
    (script !== "" && region !== "" && lookup(LIKELY_SUBTAGS, `${language}-${script}-${region}`)) ||
    (script !== "" && lookup(LIKELY_SUBTAGS, `${language}-${script}`)) ||
    (region !== "" && lookup(LIKELY_SUBTAGS, `${language}-${region}`)) ||
    lookup(LIKELY_SUBTAGS, language)
  );
}

/** Add Likely Subtags, or undefined where the table knows nothing about the language. */
export function likelySubtags(id: BaseSubtags): BaseSubtags | undefined {
  const { language } = id;
  // The codes for an unknown script and region say nothing.
  const script = id.script === "Zzzz" ? "" : id.script;
  const region = id.region === "ZZ" ? "" : id.region;
  if (language !== "und" && script !== "" && region !== "") return id;
  const tag = likelyTag(language, script, region);
  if (tag === "") return undefined;
  const hyphen = positionOf(tag, "-", 0);
  const likelyLanguage = sliceText(tag, 0, hyphen);
  return {
    language: language === "und" && likelyLanguage !== "" ? likelyLanguage : language,
    script: script === "" ? sliceText(tag, hyphen + 1, hyphen + 5) : script,
    region: region === "" ? sliceText(tag, hyphen + 6, tag.length) : region,
  };
}

/** Whether the likely subtags of `id` are those of `likely`. */
function isLikely(id: BaseSubtags, likely: BaseSubtags): boolean {
  const own = likelySubtags(id);
  return (
    own !== undefined &&
    own.language === likely.language &&
    own.script === likely.script &&
    own.region === likely.region
  );
}

/** Remove Likely Subtags: the shortest subtags that have the same likely ones as `id`. */
export function minimalSubtags(id: BaseSubtags): BaseSubtags {
  const likely = likelySubtags(id);
  if (likely === undefined) return id;
  const { language, script, region } = likely;
  const withLanguage = { language, script: "", region: "" };
  if (isLikely(withLanguage, likely)) return withLanguage;
  const withRegion = { language, script: "", region };
  if (isLikely(withRegion, likely)) return withRegion;
  const withScript = { language, script, region: "" };
  return isLikely(withScript, likely) ? withScript : likely;
}
