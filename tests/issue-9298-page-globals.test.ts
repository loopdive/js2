// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9298) `compile(source, { ir: true })`: a program uses the globals of its page, such as `window` and `fetch`, on both
// backends.
import { JSDOM } from "jsdom";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { build, run } from "./helpers/web-page.js";

// A compile keeps the worker busy for seconds; its reports need a turn.
afterEach(() => new Promise((resolve) => setImmediate(resolve)));

const PROGRAM = `
export function make(): string {
  const button = document.createElement("button");
  let seen = "";
  button.addEventListener("ping", (event) => { seen = event.type + (event as CustomEvent<{ n: number[] }>).detail.n[1]; });
  const sent = button.dispatchEvent(new CustomEvent("ping", { detail: { n: [1, 2] }, cancelable: true }));
  return [seen, sent, new window.Event("x", { bubbles: true }).bubbles].join();
}
export function kinds(): string {
  const button: unknown = document.createElement("button");
  return [button instanceof HTMLButtonElement, button instanceof HTMLInputElement, {} instanceof Node,
    new Event("x") instanceof Event].join();
}
export function store(): string {
  localStorage.setItem("a", "1");
  localStorage.b = "2";
  window.localStorage.removeItem("a");
  return [localStorage.getItem("a"), localStorage.getItem("b"), localStorage.length].join("|");
}
export function sizes(): string {
  const { innerWidth } = window;
  return [innerWidth, window === self, window.document === document, getComputedStyle(document.body).display].join();
}
export function resized(): void {
  window.addEventListener("resize", () => { document.body.title = "resized"; });
}
export function outside(): string {
  const tries = [() => { window.name = "x"; }, () => window.alert("x"), () => new XMLHttpRequest()];
  return tries.map((go) => { try { go(); return "done"; } catch (error) { return (error as Error).name; } }).join();
}
export function start(): void {
  fetch("/data", { method: "POST", headers: { a: "b" }, body: "sent" })
    .then((response) => response.json())
    .then((data) => { document.body.title = data.items[1].name + data.items.length; });
  fetch("/none").catch((error) => { document.body.lang = error.name + ":" + error.message; });
  fetch("/bytes").then((response) => response.arrayBuffer()).then((buffer) => {
    const bytes = new Uint8Array(buffer);
    document.body.id = [buffer.byteLength, bytes[0], bytes[2], new TextDecoder().decode(bytes.slice(3))].join();
  });
}`;

const DATA: Record<string, () => Response> = {
  "/data": () => Response.json({ items: [{ name: "a" }, { name: "b" }] }),
  "/bytes": () => new Response(Uint8Array.from([0, 1, 255, 104, 105])),
};

describe.each(["standalone", "linear"] as const)("#9298 the globals of a page on %s", (target) => {
  const asked: unknown[] = [];
  const fetch = async (address: string, options?: object): Promise<Response> => {
    asked.push([address, options]);
    const answer = DATA[address];
    if (!answer) throw new TypeError("Failed to fetch");
    return answer();
  };
  const localStorage = new JSDOM("", { url: "https://example.test" }).window.localStorage;
  let page: ReturnType<typeof run>;
  beforeAll(async () => {
    page = run(await build(PROGRAM, target), { fetch, localStorage, TextDecoder });
  }, 120_000);

  it("makes events", () => {
    expect(page.api.make!()).toBe("ping2,true,true");
  });

  it("knows the classes of the page", () => {
    expect(page.api.kinds!()).toBe("true,false,false,true");
  });

  it("stores what the embedder's storage takes", () => {
    expect(page.api.store!()).toBe("|2|1");
    expect({ ...localStorage }).toEqual({ b: "2" });
  });

  it("reads the window and listens to it", () => {
    expect(page.api.sizes!()).toBe("1024,true,true,block");
    page.api.resized!();
    page.window.dispatchEvent(new page.window.Event("resize"));
    expect(page.root.title).toBe("resized");
  });

  it("keeps a program in an element from the rest of the window", () => {
    expect(page.api.outside!()).toBe("Error,TypeError,TypeError");
    expect(page.window.name).toBe("");
  });

  it("fetches data, bytes and errors", async () => {
    page.api.start!();
    await expect
      .poll(() => [page.root.title, page.root.lang, page.root.id])
      .toEqual(["b2", "TypeError:Failed to fetch", "5,0,255,hi"]);
    expect(asked[0]).toEqual(["/data", { method: "POST", headers: { a: "b" }, body: "sent" }]);
  });
});

it("#9298 gives a program that has the whole page all of its window", async () => {
  const page = new JSDOM("<section></section>", { url: "https://example.test/a?b=c" });
  const source = `export function f(): string {
    window.name = "mine";
    sessionStorage.setItem("k", "v");
    return location.search + navigator.language + document.title;
  }`;
  const { api, window } = run(await build(source, "standalone"), {}, page);
  expect(api.f!()).toBe("?b=cen-US");
  expect([window.name, window.sessionStorage.getItem("k")]).toEqual(["mine", "v"]);
});

it("#9298 needs a page only where the program does not ask for it first", async () => {
  const source = 'export const f = (): string => (typeof window === "undefined" ? "none" : window.location.href);';
  expect((await build(source, "standalone")).imports).toEqual([]);
  expect((await build(source, "standalone", { platform: "web" })).imports).toHaveLength(1);
});

it.each(["standalone", "linear"] as const)("#9298 runs a handler that start-up code sets off on %s", async (target) => {
  const source = `let steps = "";
    const button = document.createElement("button");
    button.onclick = () => { steps += "click;"; };
    button.click();
    steps += "after";
    export const seen = (): string => steps;`;
  const result = await build(source, target, { deferTopLevelInit: true });
  expect(run(result).api.seen!()).toBe("click;after");
});
