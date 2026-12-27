// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10099) The files and what each may do. The browser keeps what the visitor changed. */
import type { Files } from "./linker.js";
import { checkPath } from "./paths.js";
import { type Grants, isGranted, type Permission } from "./permissions.js";
import { clear, keep, kept } from "./storage.js";

/** What the disk holds at first: each file under `files/` by its path there. */
const texts = import.meta.glob<string>("./files/**/*", { query: "?raw", import: "default", eager: true });
const FIRST_FILES: Files = Object.fromEntries(
  Object.entries(texts).map(([name, text]) => [name.replace("./files/", ""), text]),
);

const FIRST_GRANTS: Grants = {
  "bin/cat.ts": ["read"],
  "bin/clock.ts": ["time"],
  "bin/ls.ts": ["read"],
  "bin/prices.ts": ["read"],
};

interface State {
  readonly files: Files;
  readonly grants: Grants;
}

type OnChange = (path?: string, writer?: Worker) => void;

export class Disk {
  private constructor(
    private state: State,
    private readonly onChange: OnChange,
  ) {}

  /** `onChange` hears of each file whose text is new, and of new permissions without a file. */
  static async open(onChange: OnChange): Promise<Disk> {
    const state = (await kept("disk", "state")) as State | undefined;
    return new Disk(state ?? { files: FIRST_FILES, grants: FIRST_GRANTS }, onChange);
  }

  get files(): Files {
    return this.state.files;
  }

  get grants(): Grants {
    return this.state.grants;
  }

  get paths(): string[] {
    return Object.keys(this.files).sort();
  }

  /** The text of a file, or an error that names it. */
  text(path: string): string {
    if (!Object.hasOwn(this.files, path)) throw new Error(`there is no file ${path}`);
    return this.files[path]!;
  }

  /** `writer`: the program that wrote it, which knows of the change. */
  write(path: string, text: string, writer?: Worker): void {
    checkPath(path);
    if (this.files[path] === text) return;
    this.change({ files: { ...this.files, [path]: text } }, path, writer);
  }

  /** Its permissions go with it: a later file of this name has to be allowed again. */
  remove(path: string): void {
    this.text(path);
    const { [path]: _text, ...files } = this.files;
    const { [path]: _granted, ...grants } = this.grants;
    this.change({ files, grants }, path);
  }

  allow(path: string, permission: Permission, isAllowed: boolean): void {
    this.text(path);
    if (isGranted(this.grants, path, permission) === isAllowed) return;
    const others = (this.grants[path] ?? []).filter((each) => each !== permission);
    this.change({ grants: { ...this.grants, [path]: isAllowed ? [...others, permission] : others } });
  }

  /** Everything as it was at first, also the builds. */
  static async reset(): Promise<void> {
    await clear("disk");
    await clear("builds");
  }

  private change(change: Partial<State>, path?: string, writer?: Worker): void {
    this.state = { ...this.state, ...change };
    void keep("disk", "state", this.state);
    this.onChange(path, writer);
  }
}
