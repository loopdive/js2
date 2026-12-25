// The report page must honour the edition slider in its category table.
//
// Selecting an edition once left every category visible, because the view was
// built without the category×edition map and `computeAllowedCategories` read
// that as "no edition filter at all". An edition is a property of the test
// file's frontmatter; the filter reads only the map's edition KEYS.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname ?? ".", "..");
const REPORT_HTML = join(ROOT, "website", "public", "benchmarks", "report.html");
const RESULTS = join(ROOT, "website", "public", "benchmarks", "results");
const CATEGORY_EDITIONS = join(RESULTS, "test262-category-editions.json");
const STANDALONE_REPORT = join(RESULTS, "test262-standalone-report.json");

const html = readFileSync(REPORT_HTML, "utf-8");

function extractFunction(source: string, name: string): string {
  const start = source.indexOf(`function ${name}(`);
  expect(start, `${name} not found in report.html`).toBeGreaterThanOrEqual(0);
  let depth = 0;
  let seen = false;
  for (let i = start; i < source.length; i++) {
    if (source[i] === "{") {
      depth++;
      seen = true;
    } else if (source[i] === "}") {
      depth--;
      if (seen && depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`unbalanced braces while extracting ${name}`);
}

/**
 * Build the page's REAL `computeAllowedCategories` as a callable, supplying the
 * two things it closes over (`computeAllowedEditions` and `categoryEditions`). Running the
 * literal source keeps this test honest if the rule is ever edited.
 */
function buildAllowedCategories(
  source: string,
): (allowedEditions: Set<string> | null, categoryEditions: unknown) => Set<string> | null {
  const body = `
    return function (allowedEditions, categoryEditions) {
      const computeAllowedEditions = () => allowedEditions;
      ${extractFunction(source, "computeAllowedCategories")}
      return computeAllowedCategories();
    };
  `;
  return new Function(body)() as ReturnType<typeof buildAllowedCategories>;
}

describe("report page — category edition scoping", () => {
  it("reads only edition keys from the map, never its counts", () => {
    // The map is classified once for all backends, so its counts are no
    // backend's figures.
    const src = extractFunction(html, "computeAllowedCategories");
    expect(src).toContain("Object.keys(byEdition).some");
  });

  it("returns null (no filter) only when there is no edition selection", () => {
    const compute = buildAllowedCategories(html);
    const map = { "built-ins/Array": { ES5: 10 }, "built-ins/Temporal": { Proposals: 4603 } };

    // Slider at overall → no edition filter, everything visible. That is the
    // legitimate null, and it must survive.
    expect(compute(null, map)).toBeNull();

    // An edition IS selected and a map is present → a real filter.
    const allowed = compute(new Set(["ES5", "ES2026"]), map);
    expect(allowed).toBeInstanceOf(Set);
    expect(allowed?.has("built-ins/Array")).toBe(true);
    expect(allowed?.has("built-ins/Temporal")).toBe(false);
  });

  it("hides every proposal-only category under a published edition", () => {
    if (!existsSync(CATEGORY_EDITIONS) || !existsSync(STANDALONE_REPORT)) return;

    const compute = buildAllowedCategories(html);
    const map = JSON.parse(readFileSync(CATEGORY_EDITIONS, "utf-8")) as Record<string, Record<string, unknown>>;
    const standalone = JSON.parse(readFileSync(STANDALONE_REPORT, "utf-8")) as {
      categories?: Array<{ name: string }>;
    };
    const categories = standalone.categories ?? [];
    expect(categories.length).toBeGreaterThan(10);

    // Widest published selection the slider can make.
    const published = new Set<string>();
    for (const byEdition of Object.values(map)) {
      for (const ed of Object.keys(byEdition)) {
        if (/^ES(\d{4}|5|3 \/ Core|[12])$/.test(ed)) published.add(ed);
      }
    }
    const allowed = compute(published, map);
    expect(allowed, "no category filter").toBeInstanceOf(Set);

    const visible = categories.map((c) => c.name).filter((name) => allowed?.has(name));
    // The headline symptom was `built-ins/Temporal` riding along as a proposal.
    // Temporal reached Stage 4 and is ES2026 since #5173, so the published data
    // now (correctly) lists it under ES2026 and it is visible. The property
    // this guards is unchanged: every visible row carries a published edition.
    for (const name of visible) {
      expect(
        Object.keys(map[name] ?? {}).some((ed) => published.has(ed)),
        `${name} is visible without a published edition`,
      ).toBe(true);
    }
    // …and no proposal-scope category rides along.
    expect(visible).not.toContain("built-ins/AbstractModuleSource");
    // The filter must narrow, not blank the table.
    expect(visible.length).toBeGreaterThan(categories.length / 2);
  });
});
