// #9212 — the landing page shows the selected backend, WasmGC or linear memory,
// and nothing of the older lanes: their figures are never requested.
import { afterEach, describe, expect, it } from "vitest";
import { bootLandingPage, measured } from "./helpers/landing-page.js";

const counts = (pass: number) => ({ pass, fail: 100 - pass, compile_error: 0, skip: 0, total: 100 });
const report = (target: "standalone" | "linear", pass: number) =>
  measured(target, {
    timestamp: "2026-12-25T00:00:00Z",
    baseline_sha: "abcdef0123456789",
    summary: counts(pass),
    strict_summary: counts(pass - 10),
    full_summary: counts(pass),
  });
const feature = { name: "eval()", testCategories: ["language/eval-code"], passCount: 90, totalCount: 100 };
const FILES = {
  "test262-standalone-ir-report.json": report("standalone", 95),
  "ir/feature-examples-standalone.json": measured("standalone", { features: [feature] }),
};

type Page = Awaited<ReturnType<typeof bootLandingPage>>;
let page: Page;
afterEach(() => page.dom.window.close());

const donut = () => {
  const node = page.document.querySelector("#conformance-donut-slot t262-donut");
  return node && [node.getAttribute("pass"), node.getAttribute("caption-sub")];
};
const evalRow = () =>
  [...page.document.querySelectorAll(".feat-row")].find((row) =>
    row.querySelector(".feat-name")!.textContent!.startsWith("eval()"),
  )!;
const requested = () => page.requests.filter((path) => /test262|feature/.test(path) && !path.includes("es-edition"));

describe("#9212 — the backend switch on the landing page", () => {
  it("shows WasmGC, with its strict figure, date and commit", async () => {
    page = await bootLandingPage(FILES);
    expect(donut()).toEqual(["95", "WasmGC"]);
    expect(page.document.getElementById("conformance-provenance")!.textContent).toBe(
      "Measured 2026-12-25 at commit abcdef012.",
    );
    const strict = page.document.getElementById("strict-only-toggle") as HTMLInputElement;
    strict.checked = true;
    strict.dispatchEvent(new page.dom.window.Event("change"));
    expect(donut()).toEqual(["85", "strict mode, WasmGC"]);
  });

  it("scores a feature row from the selected backend's own counts", async () => {
    page = await bootLandingPage(FILES);
    expect(evalRow().querySelector(".feat-row-counts")!.textContent).toBe("90 / 100");
    expect(evalRow().querySelector(".feat-badge-pct")!.textContent).toBe("90%");
  });

  it("says that linear memory is not measured, and borrows no other figure", async () => {
    page = await bootLandingPage(FILES, "?backend=linear");
    expect(donut()).toBeNull();
    expect(page.document.getElementById("conformance-donut-slot")!.textContent).toContain("Not measured yet");
    expect(evalRow().querySelector(".feat-badge")!.textContent).toBe("–");
    expect(evalRow().querySelector(".feat-row-counts")).toBeNull();
    expect(requested().every((path) => path.startsWith("ir/linear/"))).toBe(true);
  });

  it("shows linear memory once it is measured", async () => {
    const linear = { "ir/linear/test262-standalone-ir-report.json": report("linear", 93) };
    page = await bootLandingPage({ ...FILES, ...linear }, "?backend=linear");
    expect(donut()).toEqual(["93", "Linear memory"]);
  });

  it("opens WasmGC for a link to an older lane and requests nothing of that lane", async () => {
    for (const query of ["?ir=0", "?mode=host"]) {
      page = await bootLandingPage(FILES, query);
      expect(donut()).toEqual(["95", "WasmGC"]);
      expect(requested().filter((path) => !/^ir\/|-ir-/.test(path))).toEqual([]);
    }
  });
});
