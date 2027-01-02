// @vitest-environment jsdom
import { beforeEach, expect, it } from "vitest";
import { npmPage } from "./helpers/npm-page.js";

const REQUIRED = [3, 5, 2015, 2020, 2026, "ESNext", null, 9999];
const packages = REQUIRED.map((required, index) => ({
  compile: { success: index % 2 === 0 },
  validation: { validates: index % 3 === 0 },
  esEdition: required === null ? undefined : { required, requiredLabel: `ES${required}` },
}));

beforeEach(() => history.replaceState(null, "", "?"));

async function open(shown: object[] = packages) {
  const page = await npmPage({ packages: shown });
  const slider = page.root.querySelector<HTMLInputElement>("#edition")!;
  const unknown = page.root.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  return {
    ...page,
    slider,
    set(value: number) {
      slider.value = String(value);
      slider.dispatchEvent(new Event("input"));
    },
    leaveOutUnknown() {
      unknown.checked = false;
      unknown.dispatchEvent(new Event("change"));
    },
  };
}

it("starts with all packages, also those with an unknown requirement", async () => {
  const page = await open();
  expect(page.names()).toHaveLength(8);
  expect(page.slider.getAttribute("aria-valuetext")).toBe("any edition");
  expect(page.open("pkg-6").details["Needs edition"]).toBe("Unknown");
});

it("shows the packages up to an edition, and counts only them", async () => {
  const page = await open();
  page.leaveOutUnknown();
  page.set(1);
  expect(page.slider.getAttribute("aria-valuetext")).toBe("ES5");
  expect(page.names()).toEqual(["pkg-0", "pkg-1"]);
  expect(page.totals()[0]).toBe("1 of 2packages compile to valid WebAssembly (WasmGC)");
  page.set(13);
  expect(page.names()).toHaveLength(5);
  page.set(14);
  expect(page.slider.getAttribute("aria-valuetext")).toBe("ESNext");
  expect(page.names()).toHaveLength(6);
});

it("keeps the focus and the order while the slider moves", async () => {
  const page = await open();
  page.press("Warm speed");
  page.slider.focus();
  page.set(0);
  expect(page.names()).toEqual(["pkg-0", "pkg-6", "pkg-7"]);
  expect(page.root.activeElement).toBe(page.slider);
  expect(location.search).toBe("?sort=warm");
});

it("says so when no package is left", async () => {
  const page = await open([{ esEdition: { required: 2020, requiredLabel: "ES2020" } }]);
  page.set(0);
  expect(page.names()).toEqual([]);
  expect(page.root.querySelector(".results")?.textContent).toContain("No tested package runs with this edition.");
});
