// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9168) `compile(source, { ir: true })`: a program that uses `document` works on the element its embedder gives it,
// on both backends.
import { JSDOM } from "jsdom";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { compile, compileMulti, type CompileResult, type CompileOptions } from "../src/index.js";
import { buildCompiledImports, wrapCompiledExports } from "../src/runtime.js";

// A compile keeps the worker busy for seconds; its reports need a turn.
afterEach(() => new Promise((resolve) => setImmediate(resolve)));

type Target = "standalone" | "linear";

async function build(source: string, target: Target, options: CompileOptions = {}) {
  const result = await compile(source, { ir: true, target, ...options });
  expect(result.errors).toEqual([]);
  expect(result.capabilityProviderDiagnostics ?? []).toEqual([]);
  return result;
}

/** Runs `source` in the `section` of a page. */
const load = async (source: string, target: Target) => run(await build(source, target));

function run(result: CompileResult) {
  const { window } = new JSDOM("<main><p id=outside>out</p><section></section></main>");
  const root = window.document.querySelector("section")!;
  const imports = buildCompiledImports(result, {}, { domRoot: root });
  const instance = new WebAssembly.Instance(
    new WebAssembly.Module(result.binary as BufferSource),
    imports as unknown as WebAssembly.Imports,
  );
  imports.setInstance!(instance);
  return { root, window, api: wrapCompiledExports(result, instance) as Record<string, (...args: unknown[]) => any> };
}

/** One program for all questions, because a compile takes seconds. */
const PROGRAM = `
const box = document.createElement("div");
box.textContent = "hé 𝄞 \\"quoted\\"";
box.style.cssText = "color: red";
box.style.background = "blue";
document.body.appendChild(box);
let text = "";
const input = document.createElement("input");
document.body.append(input);
const onInput = (event: Event) => {
  event.preventDefault();
  text += event.type + ":" + (event.target as HTMLInputElement).value + (event.currentTarget === input) + ";";
};
input.addEventListener("input", onInput);
input.onclick = () => { text += "click;"; };
export function stop(): void { input.removeEventListener("input", onInput); }
export function seen(): string { return text; }

export function read(): string {
  const found = document.querySelectorAll("b, i");
  const names: string[] = [];
  for (let index = 0; index < found.length; index++) names.push(found[index]!.tagName);
  for (const child of Array.from(document.body.children)) names.push(child.id);
  const a = document.getElementById("a") as HTMLElement;
  return [
    a === document.querySelector("#a"), document.getElementById("none") === null, a.getAttribute("none") === null,
    a.title === "", Number.isNaN((document.querySelector("video") as HTMLVideoElement).duration), names.join(),
  ].join(" ");
}

export function nested(): string {
  const steps: string[] = [];
  const outer = document.createElement("div");
  const inner = document.createElement("button");
  outer.append(inner);
  inner.addEventListener("click", () => { steps.push("inner"); outer.click(); steps.push("after " + inner.tagName); });
  outer.addEventListener("click", (event) => { steps.push("outer"); event.stopPropagation(); });
  inner.click();
  return steps.join();
}

export function wrong(): string {
  try { document.querySelector("!!"); return "no error"; } catch (error) { return (error as Error).name; }
}

export function reach(): string {
  const answers = [document.body.parentElement === null, document.getElementById("outside") === null,
    document.body.ownerDocument === null, document.body.nextSibling === null];
  for (const change of [() => document.body.remove(), () => { document.body.outerHTML = "x"; },
    () => document.body.insertAdjacentHTML("beforebegin", "x")]) {
    try { change(); answers.push(false); } catch { answers.push(true); }
  }
  document.body.insertAdjacentHTML("beforeend", "<u></u>");
  return answers.join();
}

export function around(): string {
  const tries = [() => document.createElement("div").appendChild(document.body), () => document.createRange()];
  return tries.map((change) => { try { change(); return "done"; } catch (error) { return (error as Error).name; } }).join();
}
let kept: Element | undefined;
export function keep(): void { kept = document.body.appendChild(document.createElement("em")); }
export function useKept(): string {
  try { kept!.insertAdjacentHTML("afterend", "x"); return "done"; } catch (error) { return (error as Error).message; }
}

export function shadow(): string {
  const shadow = document.body.appendChild(document.createElement("div")).attachShadow({ mode: "open" });
  shadow.innerHTML = "<s>in</s>";
  return shadow.querySelector("s")!.textContent + (shadow.host.shadowRoot === shadow);
}

export function order(): string {
  const steps: string[] = [];
  const button = document.createElement("button");
  button.onclick = function (this: GlobalEventHandlers) { steps.push("click" + (this === button)); };
  Promise.resolve().then(() => { steps.push("job"); late = steps.join(); });
  button.click();
  steps.push("after");
  return steps.join();
}
let late = "";
export function lateOrder(): string { return late; }

export function names(): string {
  const box = document.createElement("div");
  box.dataset.kind = "x";
  box.style.fill = "red";
  const animated = document.body as unknown as { fill(color: string): string };
  return box.outerHTML + animated.fill("blue");
}`;

describe.each(["standalone", "linear"] as const)("#9168 a web page on %s", (target) => {
  let page: Awaited<ReturnType<typeof load>>;
  beforeAll(async () => {
    page = await load(PROGRAM, target);
  }, 120_000);

  it("makes elements when the program starts", () => {
    expect(page.root.innerHTML).toBe('<div style="color: red; background: blue;">hé 𝄞 "quoted"</div><input>');
  });

  it("calls the program for events, and hands their objects over", () => {
    const { root, window, api } = page;
    const input = root.querySelector("input")!;
    const type = (value: string) => {
      input.value = value;
      const event = new window.Event("input", { cancelable: true });
      input.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(type("one")).toBe(true);
    input.click();
    api.stop!();
    expect(type("two")).toBe(false);
    expect(api.seen!()).toBe("input:onetrue;click;");
  });

  it("answers a call while the page calls the program", () => {
    expect(page.api.nested!()).toBe("inner,outer,after BUTTON,outer");
  });

  it("throws the page's errors in the program", () => {
    expect(page.api.wrong!()).toBe("SyntaxError");
  });

  it("reads the page and finds the same objects again", () => {
    const { root, api } = page;
    root.innerHTML = "<div id=a><b></b><i></i></div><video id=v></video>";
    Object.defineProperty(root.querySelector("video"), "duration", { value: NaN });
    expect(api.read!()).toBe("true true true true true B,I,a,v");
  });

  it("keeps the program inside its element", () => {
    const { root, api } = page;
    root.innerHTML = "";
    expect(api.reach!()).toBe("true,true,true,true,true,true,true");
    expect(root.outerHTML).toBe("<section><u></u></section>");
  });

  it("keeps the program from moving its element and from what the page took away", () => {
    const { root, window, api } = page;
    root.innerHTML = "";
    expect(api.around!()).toBe("Error,TypeError");
    api.keep!();
    window.document.querySelector("main")!.append(root.querySelector("em")!);
    expect(api.useKept!()).toMatch(/moved this node out/);
    expect(window.document.querySelector("main")!.lastElementChild!.outerHTML).toBe("<em></em>");
  });

  it("works in shadow trees", () => {
    expect(page.api.shadow!()).toBe("intrue");
  });

  it("gives a handler its element, and runs promise jobs after the code that waits for the page", () => {
    expect(page.api.order!()).toBe("clicktrue,after");
    expect(page.api.lateOrder!()).toBe("clicktrue,after,job");
  });

  it("tells a method from a property of the same name, and sets entries of any name", () => {
    Object.assign(page.root, { fill: (color: string) => `filled ${color}` });
    expect(page.api.names!()).toBe('<div data-kind="x" style="fill: red;"></div>filled blue');
  });

  it("names what a program needs, and needs nothing where `document` is the program's own", async () => {
    const result = await build("export function f(): void { document.body.click(); }", target);
    expect(result.capabilityRequirements).toMatchObject([{ id: "page", selectedProviders: ["embedder"] }]);
    for (const source of [
      "export function f(document: { id: number }): number { return document.id; }",
      'export function f(): string { return typeof document === "undefined" ? "none" : document.body.tagName; }',
    ]) {
      expect((await build(source, target)).imports).toEqual([]);
    }
  });

  it("has no `document` where its embedder has no page", async () => {
    const result = await build(
      'export function f(): string { return typeof document === "undefined" ? "none" : document.body.tagName; }',
      target,
      { platform: "web" },
    );
    const imports = buildCompiledImports(result);
    const module = new WebAssembly.Module(result.binary as BufferSource);
    const instance = new WebAssembly.Instance(module, imports as unknown as WebAssembly.Imports);
    expect((wrapCompiledExports(result, instance) as { f(): string }).f()).toBe("none");
  });

  it("finds the page in every file of a program", async () => {
    const files = {
      "./src/main.ts":
        'import { tag } from "./parts/tag";\nexport const f = (): string => tag() + document.body.tagName;',
      "./src/parts/tag.ts": "export const tag = (): string => document.body.tagName;",
    };
    const result = await compileMulti(files, "./src/main.ts", { ir: true, target });
    expect(result.errors).toEqual([]);
    expect(run(result).api.f!()).toBe("SECTIONSECTION");
  });
});

it("#9168 leaves a script its own `document`", async () => {
  const result = await compile("var document = { id: 7 }; console.log(document.id);", {
    ir: true,
    target: "standalone",
    fileName: "a.js",
  });
  expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
  expect(result.capabilityRequirements?.map(({ id }) => id) ?? []).not.toContain("page");
});

describe("#9168 promises and errors of a web page's program", () => {
  // Linear memory has no async exports yet.
  it("settles a promise when an event resolves it", async () => {
    const { root, api } = await load(
      `export async function main(): Promise<string> {
        const button = document.createElement("button");
        document.body.append(button);
        const event = await new Promise<Event>((resolve) => button.addEventListener("click", resolve, { once: true }));
        return "clicked " + event.type;
      }`,
      "standalone",
    );
    const answer = api.main!();
    root.querySelector("button")!.click();
    expect(await answer).toBe("clicked click");
  });

  it.each(["standalone", "linear"] as const)("hands an error of a handler to the page on %s", async (target) => {
    const { root, window } = await load(`document.body.onclick = () => { throw new RangeError("too far"); };`, target);
    const errors: string[] = [];
    window.addEventListener("error", (event) => {
      errors.push(String(event.error));
      event.preventDefault();
    });
    root.click();
    expect(errors).toEqual(["RangeError: too far"]);
  });
});
