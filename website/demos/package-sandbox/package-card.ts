// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9909) One package on the page: its code in an editor, what that can reach, and what its module can ask for. */
import type { PackageReach } from "../../../src/reach/package-reach.js";
import { linesOf } from "../../../src/reach/reach-growth.js";
import { choice, duration } from "../../public/shared/demo.js";
import { element, kilobytes } from "../../public/shared/element.js";
import { type Built, buildOf, reachOf } from "./compiler.js";
import { IMPORT_TITLES } from "./door.js";
import { type Files, FIRST, type ShopPackage } from "./packages.js";

/** How long the visitor has to stop typing before the code is compiled, in milliseconds. */
const PAUSE = 1000;

/** The package as it is when the shop checks out: what the visitor changes meanwhile is for the next time. */
export interface Taken {
  readonly shopPackage: ShopPackage;
  readonly files: Files;
  readonly mayLoad: readonly string[];
  readonly list: PackageReach;
  /** The list that the shop has accepted. */
  readonly accepted: PackageReach;
}

export class PackageCard {
  readonly node = element("article");
  private files!: Files;
  private list!: Promise<PackageReach>;
  /** Of the first version, until the visitor accepts another. */
  private accepted!: Promise<PackageReach>;
  private readonly tabs = element("div", { className: "actions" });
  private readonly editor = element("textarea", { spellcheck: false });
  private readonly reaches = element("ul");
  private readonly module = element("ul");
  private readonly addresses: HTMLInputElement;
  private readonly versions: { buttons: HTMLButtonElement[]; press(index: number): void };
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly shopPackage: ShopPackage) {
    const { name, about, versions } = shopPackage;
    this.versions = choice(
      Object.keys(versions),
      (version: string) => version,
      (version: string) => this.open(versions[version]!),
    );
    this.editor.setAttribute("aria-label", `Code of ${name}`);
    this.addresses = element("input", { placeholder: "none", spellcheck: false });
    this.addresses.setAttribute("aria-label", `Addresses that ${name} may load`);
    this.node.append(
      element("h3", { textContent: name }),
      element("p", { className: "facts", textContent: about }),
      element("div", { className: "actions" }, ...this.versions.buttons),
      this.tabs,
      this.editor,
      element("h4", { textContent: "Its code can reach" }),
      this.reaches,
      element("h4", { textContent: "Its module can ask for" }),
      this.module,
      element("h4", { textContent: "Addresses you let it load" }),
      this.addresses,
    );
    this.reset();
  }

  /** The addresses the visitor allows, in full. */
  private get mayLoad(): string[] {
    const texts = this.addresses.value.split(/\s+/).filter(Boolean);
    return texts.filter((text) => URL.canParse(text, location.href)).map((text) => new URL(text, location.href).href);
  }

  install(version: string): void {
    this.versions.press(Object.keys(this.shopPackage.versions).indexOf(version));
  }

  /** Code that is no version of the package. */
  try(files: Files): void {
    for (const button of this.versions.buttons) button.setAttribute("aria-pressed", "false");
    this.open(files);
  }

  async take(): Promise<Taken> {
    const { shopPackage, files, mayLoad } = this;
    const [list, accepted] = await Promise.all([this.list, this.accepted]);
    return { shopPackage, files, mayLoad, list, accepted };
  }

  accept(list: PackageReach): void {
    this.accepted = Promise.resolve(list);
    void this.showList();
  }

  /** Back to the start, where the shop has accepted the first version of the package. */
  reset(): void {
    this.accepted = this.listOf(this.shopPackage.versions[FIRST]!);
    this.addresses.value = this.shopPackage.mayLoad.join(" ");
    this.install(FIRST);
  }

  async build(): Promise<Built> {
    clearTimeout(this.timer);
    const { files } = this;
    const building = buildOf(files, this.shopPackage.entry);
    this.showModule("compiling …");
    try {
      const made = await building;
      if (files === this.files) this.showModule(...describe(made));
      return made;
    } catch (error) {
      if (files === this.files) this.showModule((error as Error).message, "bad");
      throw error;
    }
  }

  private open(files: Files): void {
    this.files = files;
    const tabs = choice(
      Object.keys(files),
      (name: string) => name,
      (name: string) => {
        this.editor.value = this.files[name]!;
        this.editor.oninput = () => {
          for (const button of this.versions.buttons) button.setAttribute("aria-pressed", "false");
          this.change({ ...this.files, [name]: this.editor.value });
        };
      },
    );
    this.tabs.replaceChildren(...(tabs.buttons.length > 1 ? tabs.buttons : []));
    tabs.press(0);
    this.change(files);
  }

  private change(files: Files): void {
    this.files = files;
    this.list = this.listOf(files);
    void this.showList();
    this.showModule("waits for the build");
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.build().catch(() => {}), PAUSE);
  }

  private async listOf(files: Files): Promise<PackageReach> {
    const { name, entry } = this.shopPackage;
    return { name, version: "", digest: JSON.stringify(files), ...(await reachOf(files, entry)) };
  }

  private async showList(): Promise<void> {
    const { list, accepted } = this;
    const lines = await Promise.all([list, accepted]).then(
      ([now, before]) => linesFor(now, linesOf(before)),
      (error: Error) => [element("li", { className: "bad", textContent: error.message })],
    );
    if (list === this.list && accepted === this.accepted) this.reaches.replaceChildren(...lines);
  }

  private showModule(textContent: string, className = ""): void {
    this.module.replaceChildren(element("li", { textContent, className }));
  }
}

/** The list for the page, where what is not in `before` stands out. */
function linesFor(list: PackageReach, before: readonly string[]): HTMLElement[] {
  const lines = linesOf(list);
  if (lines.length === 0) return [element("li", { className: "good", textContent: "nothing outside itself" })];
  return lines.map((line) => element("li", { className: before.includes(line) ? "" : "new", textContent: line }));
}

function describe({ binary, time }: Built): [text: string, className: string] {
  const imports = WebAssembly.Module.imports(new WebAssembly.Module(binary as BufferSource));
  const facts = `${kilobytes(binary.length)}, compiled in ${duration(time)}`;
  if (imports.length === 0) return [`nothing: it has no imports (${facts})`, "good"];
  const titles = imports.map(({ name }) => IMPORT_TITLES[name] ?? `${name}, which it does not get`);
  return [`${titles.join("; ")} (${facts})`, ""];
}
