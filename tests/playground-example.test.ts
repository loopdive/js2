import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { compile } from "../src/index.js";
import { instantiateStandalone } from "../website/playground/standalone-embedder.js";

// The playground names no compiler path, so these tests take the default of a user.
beforeAll(() => void vi.stubEnv("JS2WASM_DEFAULT_PATH", undefined));

// Follow the raw import used by the editor so this test cannot silently keep
// exercising an old example after the playground's default changes.
const playgroundUrl = new URL("../website/playground/main.ts", import.meta.url);
const playgroundSource = readFileSync(playgroundUrl, "utf8");
const defaultImport = playgroundSource.match(/import DEFAULT_SOURCE from "([^"?]+)\?raw";/);
if (!defaultImport) throw new Error("Playground DEFAULT_SOURCE raw import was not found");
const exampleUrl = new URL(defaultImport[1]!, playgroundUrl);
const source = readFileSync(exampleUrl, "utf8");

const texts = (element: Element) => Array.from(element.children, (child) => child.textContent);

function price(year: number, month: number, day: number): number {
  return ((((year * 373 + month * 631 + day * 997) & 0x7fffffff) % 18) + 2) * 50;
}

describe.each(["standalone", "linear"] as const)("playground default example on %s", (target) => {
  it("compiles, renders the calendar, and runs its date-selection and navigation callbacks", async () => {
    const result = await compile(source, { target, deferTopLevelInit: true });
    expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);

    const { window } = new JSDOM("<body><p>stale</p></body>");
    const { body } = window.document;
    const logs: string[] = [];
    // As Run in the playground, with the clock stopped at one instant.
    const { exports, flushStdout } = await instantiateStandalone(result, {
      page: body,
      dateNow: () => Date.parse("2026-12-15T12:00:00Z"),
      onStdout: (line) => logs.push(line),
    });
    (exports.main as () => void)();

    expect(body.children).toHaveLength(1);
    expect(body.style.background).toBe("rgb(17, 17, 17)");
    const wrap = body.children[0]!;
    expect(wrap.children).toHaveLength(7);
    const [header, weekdays, grid, lowerWeekdays, nav, footer, totalFooter] = wrap.children;
    expect(texts(header!)).toEqual(["Dec", "2026"]);
    const dayNames = ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"];
    expect(texts(weekdays!)).toEqual(dayNames);
    expect(texts(lowerWeekdays!)).toEqual(dayNames);
    expect(grid!.children).toHaveLength(35);
    // Days of the neighbouring months cannot be chosen.
    const days = () =>
      Array.from(grid!.children as HTMLCollectionOf<HTMLElement>).filter((cell) => cell.style.cursor === "pointer");
    expect(days()).toHaveLength(31);
    const dayCell = (day: number): HTMLElement => days()[day - 1]!;
    const fire = (element: Element, type: string): boolean => element.dispatchEvent(new window.Event(type));
    expect(dayCell(15).style.background).toBe("rgb(124, 58, 237)");
    expect(dayCell(10).children[1]!.textContent).toBe(`${price(2026, 11, 10)} €`);
    fire(dayCell(10), "mouseenter");
    expect(dayCell(10).style.background).toBe("rgb(34, 34, 34)");
    fire(dayCell(10), "mouseleave");
    expect(dayCell(10).style.background).toBe("transparent");

    const nights = footer!.children[1]!;
    const total = totalFooter!.children[0]!;
    fire(dayCell(10), "click");
    expect(nights.textContent).toBe("0 nights");
    expect(dayCell(10).style.background).toBe("rgb(255, 255, 255)");
    fire(dayCell(13), "click");
    expect(nights.textContent).toBe("3 nights");
    expect(total.textContent).toBe(`${price(2026, 11, 10) + price(2026, 11, 11) + price(2026, 11, 12)} €`);
    expect(dayCell(11).style.background).toBe("rgb(51, 51, 51)");
    fire(totalFooter!.children[1]!, "click");
    flushStdout();
    expect(logs).toEqual(["saved 10-13"]);

    fire(footer!.children[0]!, "click");
    expect(nights.textContent).toBe("0 nights");
    expect(total.textContent).toBe("");
    // jsdom leaves `background:transparent` out.
    expect(dayCell(10).style.background).toBe("");

    fire(dayCell(20), "click");
    fire(dayCell(18), "click");
    expect(nights.textContent).toBe("2 nights");
    expect(total.textContent).toBe(`${price(2026, 11, 18) + price(2026, 11, 19)} €`);
    fire(nav!.children[1]!, "click");
    expect(texts(header!)).toEqual(["Jan", "2027"]);
    expect(nights.textContent).toBe("0 nights");
    expect(total.textContent).toBe("");
    expect(days()).toHaveLength(31);
    expect(dayCell(1).children[1]!.textContent).toBe(`${price(2027, 0, 1)} €`);
    fire(nav!.children[0]!, "click");
    expect(texts(header!)).toEqual(["Dec", "2026"]);
    expect(dayCell(15).style.background).toBe("rgb(124, 58, 237)");
  });
});
