// The npm page's components in a real shadow DOM, with their published files replaced. For test files with the jsdom
// environment.
import { vi } from "vitest";

interface Report {
  packages: object[];
  generatedAt?: string;
  [field: string]: unknown;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const plain = (node: Element | null | undefined) => node?.textContent?.replace(/\s+/g, " ").trim();

/** Every package gets a version, an entry and a successful build unless it says otherwise. */
const complete = (data: object, index: number) => ({
  name: `pkg-${index}`,
  version: "1.0.0",
  entryFile: "index.js",
  compile: { success: true },
  validation: { validates: true },
  ...data,
});

/** The shadow root of a component of the page; `files` answers its requests, and a file it lacks is missing. */
export async function mount(component: string, files: Record<string, unknown>, attributes: object) {
  vi.stubGlobal("fetch", async (url: string) =>
    files[url] ? Response.json(files[url]) : new Response(null, { status: 404 }),
  );
  // Without a layout, everything is in view.
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private seen: (entries: object[]) => void) {}
      observe = () => this.seen([{ isIntersecting: true }]);
      disconnect() {}
    },
  );
  await import(`../../website/components/${component}.js`);
  const mounted = document.createElement(component);
  for (const [name, value] of Object.entries(attributes)) mounted.setAttribute(name, value);
  document.body.replaceChildren(mounted);
  await settle();
  await settle();
  return mounted.shadowRoot!;
}

export async function npmPage(
  report: Report,
  { history, parents, attributes = {} }: { history?: object; parents?: object; attributes?: object } = {},
) {
  const files: Record<string, unknown> = {
    report: { generatedAt: "2026-12-27T00:00:00Z", ...report, packages: report.packages.map(complete) },
    history,
    parents,
  };
  const sources = { src: "report", "history-src": "history", "parents-src": "parents", ...attributes };
  const root = await mount("npm-compat-chart", files, sources);
  const row = (name: string) =>
    [...root.querySelectorAll("tbody")].find((body) => body.querySelector("button")?.textContent === name)!;
  return {
    root,
    names: () => [...root.querySelectorAll("tbody")].map((body) => body.querySelector("button")?.textContent),
    titles: () => [...root.querySelectorAll(".head.program")].map((title) => title.textContent),
    totals: () =>
      [...root.querySelectorAll(".totals div")].map(
        (figure) => `${plain(figure.querySelector("dd"))}${plain(figure.querySelector("dt"))}`,
      ),
    /** What a package's row says while it is closed. */
    row: (name = "pkg-0") => plain(row(name)),
    /** The details of a package, each row by its name. */
    open(name = "pkg-0") {
      const body = row(name);
      if (!body.querySelector(".detail")) body.querySelector("button")!.click();
      const terms = [...body.querySelectorAll(".detail dt")];
      const details = terms.map((term) => [term.textContent, plain(term.nextElementSibling)]);
      return { body, details: Object.fromEntries(details) as Record<string, string | undefined> };
    },
    press(label: string) {
      [...root.querySelectorAll<HTMLButtonElement>(".choice button")].find((b) => b.textContent === label)!.click();
    },
  };
}
