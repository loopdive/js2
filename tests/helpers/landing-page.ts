// Boots the real website/index.html in jsdom with stubbed conformance data.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { JSDOM, VirtualConsole } from "jsdom";

const WEBSITE = resolve(import.meta.dirname, "..", "..", "website");

/** A measured IR envelope of 100 cases, as the site's publisher writes it, with `fields` added. */
export const measured = (target: "standalone" | "linear", fields: object = {}) => ({
  compilerPath: "ir",
  requestedCompilerPath: "ir",
  measurementState: "measured",
  compilerPathVerified: false,
  executionCompilerPath: "unknown",
  mode: { target },
  attemptedCases: 100,
  completedCases: 100,
  skippedCases: 0,
  compileErrorCases: 0,
  compileTimeoutCases: 0,
  verifiedExecutionCases: 0,
  unverifiedExecutionCases: 100,
  ...fields,
});

/** `files` maps a path below benchmarks/results/ to its content; every other request is a 404. */
export async function bootLandingPage(files: Record<string, unknown>, query = "") {
  const requests: string[] = [];
  const dom = new JSDOM(readFileSync(resolve(WEBSITE, "index.html"), "utf8"), {
    runScripts: "dangerously",
    pretendToBeVisual: true,
    url: `https://js2.test/${query}`,
    virtualConsole: new VirtualConsole(), // swallow canvas/chart noise
    beforeParse(window: any) {
      const nothing = () => {};
      window.matchMedia = () => ({ matches: false, addEventListener: nothing, removeEventListener: nothing });
      window.scrollTo = nothing;
      window.IntersectionObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
      // jsdom does not load <script src>; the inline scripts need this one from their first line.
      window.eval(readFileSync(resolve(WEBSITE, "components", "t262-view-state.js"), "utf8"));
      window.fetch = async (url: unknown) => {
        const path = String(url).replace(/^.*\/benchmarks\/results\//, "");
        requests.push(path);
        if (path.endsWith("es-edition-features.json")) return { ok: true, json: async () => ({ features: [] }) };
        return path in files ? { ok: true, json: async () => files[path] } : { ok: false, json: async () => ({}) };
      };
    },
  });
  await new Promise((done) => setTimeout(done, 300)); // the page's own hydration
  return { dom, document: dom.window.document, requests };
}
