// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8270) ONE reader for the list fields of a test262 frontmatter block. The
// runner loads a test's includes from it and the edition classifier reads the
// same includes as edition evidence, so the two cannot disagree on them.

/**
 * A YAML list field (`features`, `flags`, `includes`) of a frontmatter block:
 * inline (`includes: [a.js, b.js]`) or one `- item` line per entry directly
 * under the key.
 *
 * @param {string} yaml the text between the frontmatter markers
 * @param {string} name the field name
 * @returns {string[] | undefined}
 */
export function frontmatterList(yaml, name) {
  const inline = yaml.match(new RegExp(`^${name}:\\s*\\[([^\\]]*)\\]`, "m"));
  if (inline) {
    return inline[1]
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean);
  }
  const block = yaml.match(new RegExp(`^${name}:\\s*\\n((?:[ \\t]+-\\s*.*(?:\\n|$))+)`, "m"));
  if (!block) return undefined;
  return block[1]
    .split("\n")
    .map((line) => line.replace(/^\s*-\s*/, "").trim())
    .filter(Boolean);
}
