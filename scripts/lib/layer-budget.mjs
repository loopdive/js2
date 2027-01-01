// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// scripts/lib/layer-budget.mjs — the line budget of the compiler's layers (#10761).
//
// Project-lead decision of 2026-12-31: the middle of the compiler, its built-in functions and its output do not
// grow any more. The file and function ceilings bound one unit each and nothing bounded their sum, so the three
// layers grew by half in eight days. A change-set that adds code lines to a layer takes as many out of the same
// layer, or its issue file grants it a number with a reason.

import { numericAllowancesIn } from "./change-scope.mjs";
import { codeLines, rawLines } from "./line-counts.mjs";

/** A source belongs to the layer with the longest matching prefix. A source that matches none is not budgeted. */
export const LAYERS = [
  {
    id: "middle",
    what: "from the syntax tree to the decision about every value: IR, analyses, passes",
    prefixes: ["src/ir/", "src/node/ir/"],
  },
  {
    id: "built-ins",
    what: "the standard library: hand-built bodies, their tables, and the library written in JavaScript",
    prefixes: [
      "src/stdlib/",
      "src/node/stdlib/",
      "src/wasi/stdlib/",
      "src/wasi/wasmgc/",
      "src/ir/program/dynamic-",
      "src/ir/realm/",
      "src/ir/realm-library/",
      "src/runtime/wasmgc/values/",
      "src/backend/wasmgc/resources/",
    ],
  },
  {
    id: "output",
    what: "the backends, the emitters and the core of the runtime",
    prefixes: [
      "src/backend/",
      "src/runtime/",
      "src/wasm/",
      "src/emit/",
      "src/native/",
      "src/link/",
      "src/wasi/platform/",
      "src/wasi/native/",
      "src/wasi/runtime/",
      "src/component-model/runtime/",
    ],
  },
];

/** `<GRANT_KEY>-<layer id>:` in the frontmatter of the change-set's own issue file, with `count:` and `reason:`. */
export const GRANT_KEY = "layer-budget-allow";

const BY_PREFIX = LAYERS.flatMap(({ id, prefixes }) => prefixes.map((prefix) => ({ id, prefix }))).sort(
  (a, b) => b.prefix.length - a.prefix.length,
);

/** A generated source follows what it is generated from, so it is not budgeted. */
const isGenerated = (path) => path.includes("/generated/") || path.endsWith(".generated.ts");

/** The budgeted layer of a source, or undefined. */
export function layerOf(path) {
  if (isGenerated(path)) return undefined;
  return BY_PREFIX.find(({ prefix }) => path.startsWith(prefix))?.id;
}

const sizeOf = (path, text) => (text === undefined ? 0 : codeLines(path, text));

/**
 * The code lines a change-set adds to each layer, with the files that changed its size. `changes` holds each changed
 * source with its text `before` and `after`; a text is undefined on the side where the file does not exist.
 *
 * @returns {Map<string, { lines: number, files: { path: string, lines: number }[] }>}
 */
export function layerGrowth(changes) {
  const growth = new Map(LAYERS.map(({ id }) => [id, { lines: 0, files: [] }]));
  for (const { path, before, after } of changes) {
    const layer = growth.get(layerOf(path));
    if (!layer) continue;
    const lines = sizeOf(path, after) - sizeOf(path, before);
    if (lines === 0) continue;
    layer.lines += lines;
    layer.files.push({ path, lines });
  }
  return growth;
}

/**
 * What the issue files of a change-set grant each layer. The counts of several files add up, as their growth does.
 * `invalid` names each declaration without a positive count and a reason; it grants nothing.
 *
 * @returns {{ grants: Map<string, { count: number, sources: string[] }>, invalid: string[] }}
 */
export function layerGrants(issueFiles) {
  const grants = new Map();
  const invalid = [];
  for (const { id } of LAYERS) {
    const key = `${GRANT_KEY}-${id}`;
    const found = numericAllowancesIn(issueFiles, key);
    invalid.push(...found.invalid.map((source) => `${key} in ${source}`));
    if (found.declarations.length === 0) continue;
    grants.set(id, {
      count: found.declarations.reduce((sum, declaration) => sum + declaration.count, 0),
      sources: found.declarations.map((declaration) => declaration.source),
    });
  }
  return { grants, invalid };
}

const signed = (lines) => (lines > 0 ? `+${lines}` : String(lines));

/**
 * The layer rule over a change-set.
 *
 * @returns {{
 *   over: { id: string, lines: number, granted: number, grown: { path: string, lines: number }[] }[],
 *   used: string[],
 *   summary: string,
 * }} the layers that grew by more than their grant, each with the files that grew, largest first; one line for each
 *   grant that covers growth; and every layer's growth in one line
 */
export function judgeLayers(growth, grants) {
  const over = [];
  const used = [];
  const parts = [];
  for (const [id, { lines, files }] of growth) {
    const grant = grants.get(id);
    const granted = grant?.count ?? 0;
    parts.push(`${id} ${signed(lines)}`);
    if (lines <= 0) continue;
    if (lines <= granted) {
      used.push(`    layer ${id}: +${lines} code lines, ${granted} granted by ${grant.sources.join(", ")}`);
      continue;
    }
    const grown = files.filter((file) => file.lines > 0).sort((a, b) => b.lines - a.lines);
    over.push({ id, lines, granted, grown });
  }
  return { over, used, summary: parts.join(", ") };
}

const LISTED_FILES = 8;

/** What the gate prints for the layers over budget: their growth, the files behind it, and how to grant it. */
export function overBudgetReport(over) {
  const out = ["  Layers grown past their budget (#10761), in code lines:"];
  for (const { id, lines, granted, grown } of over) {
    out.push(`    ${id}: +${lines}${granted > 0 ? ` (${granted} granted)` : ""}`);
    for (const file of grown.slice(0, LISTED_FILES)) out.push(`      +${file.lines} ${file.path}`);
    if (grown.length > LISTED_FILES) out.push(`      … and ${grown.length - LISTED_FILES} more file(s)`);
  }
  out.push(
    "",
    "A layer of the compiler does not grow: take as many code lines out of the same layer in this change-set as",
    "it adds (blank lines, comments and imports do not count). Where the growth cannot be offset here, grant it in",
    "the YAML frontmatter of this PR's own issue file, with the reason:",
    "",
  );
  for (const { id, lines } of over) {
    out.push(`  ${GRANT_KEY}-${id}:`, `    count: ${lines}`, `    reason: "<date>: <why it cannot be offset here>"`);
  }
  out.push("", "`node scripts/check-loc-budget.mjs --layers` prints the size of each layer.");
  return out.join("\n");
}

/**
 * Files, raw lines and code lines of each layer over `sources` ({ path, text }), with `unbudgeted` for the rest.
 *
 * @returns {Map<string, { files: number, raw: number, code: number }>}
 */
export function layerSizes(sources) {
  const sizes = new Map([...LAYERS.map(({ id }) => id), "unbudgeted"].map((id) => [id, { files: 0, raw: 0, code: 0 }]));
  for (const { path, text } of sources) {
    const size = sizes.get(layerOf(path) ?? "unbudgeted");
    size.files++;
    size.raw += rawLines(text);
    size.code += codeLines(path, text);
  }
  return sizes;
}
