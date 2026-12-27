// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10099) Starts programs, swaps better builds in while they run, and ends them. */
import { duration } from "../../public/shared/demo.js";
import { kilobytes } from "../../public/shared/element.js";
import { Builder } from "./builder.js";
import type { BuildAnswer } from "./compile-worker.js";
import type { Disk } from "./disk.js";
import type { Files } from "./linker.js";
import type { Order, Report } from "./process.js";

/** A program with pictures, as the page shows it. */
export interface Screen {
  show(picture: string, time: number): void;
  /** Which build draws now. */
  form(text: string): void;
  /** With `isStopped` the program draws no more until something changes, else the version before goes on. */
  fail(message: string, isStopped?: boolean): void;
  close(): void;
}

export interface Desk {
  /** A line about what the system did. */
  note(text: string, isRefusal?: boolean): void;
  open(title: string, onClose: () => void): Screen;
}

export interface Running {
  readonly number: number;
  readonly root: string;
}

interface WindowProcess extends Running {
  readonly worker: Worker;
  readonly screen: Screen;
  /** The newest build that was sent, by its number. An older one that is ready late is not sent any more. */
  version: number;
  paths: readonly string[];
  /** Whether the files are now such that no build of them was possible. */
  isBroken: boolean;
  /** What the builds that were sent are called, by version, until they draw. */
  readonly forms: Map<number, string>;
}

const newWorker = (): Worker => new Worker(new URL("./process-worker.ts", import.meta.url), { type: "module" });

const FORMS = { linked: "modules linked, not optimized", joined: "optimized as one module" };

/** The same refusal comes with every picture. */
const MOST_NOTES = 5;

export class Kernel {
  private readonly builder = new Builder();
  private readonly windows = new Map<number, WindowProcess>();
  private count = 0;

  constructor(
    private readonly disk: Disk,
    private readonly desk: Desk,
  ) {}

  get running(): readonly Running[] {
    return [...this.windows.values()];
  }

  /**
   * Runs `root` to its end and answers its output, or opens a window for it and answers undefined. `print` gets what it
   * says meanwhile.
   */
  async run(
    root: string,
    args: readonly string[],
    input: string,
    { print, signal }: { print: (text: string) => void; signal: AbortSignal },
  ): Promise<string | undefined> {
    const { files } = this.disk;
    const build = await unlessEnded(signal, this.builder.soon(files, root));
    this.noteBuild(root, build);
    const isWindow = build.functions.includes("frame");
    if (!isWindow && !build.functions.includes("main"))
      throw new Error(`${root} is no program: it exports neither main nor frame`);
    const worker = newWorker();
    const start: Order = {
      start: build.parts,
      files: this.disk.files,
      grants: this.disk.grants,
      args,
      input,
      isWindow,
    };
    if (isWindow) {
      this.openWindow(root, worker, build, files);
      worker.postMessage(start);
      return undefined;
    }
    if (build.form === "linked") void this.optimize(root, build, files);
    const heard = this.listener(worker, print);
    const answer = new Promise<string>((resolve, reject) => {
      worker.onerror = ({ message }) => reject(new Error(message));
      worker.onmessage = ({ data }: MessageEvent<Report>) => {
        if ("answer" in data) resolve(data.answer);
        else if ("error" in data) reject(new Error(data.error));
        else heard(data);
      };
      worker.postMessage(start);
    });
    try {
      return await unlessEnded(signal, answer);
    } finally {
      worker.terminate();
    }
  }

  end(number: number): void {
    const found = this.windows.get(number);
    if (!found) throw new Error(`no program has the number ${number}`);
    this.windows.delete(number);
    found.worker.terminate();
    found.screen.close();
  }

  /** The disk has changed: programs that run hear of it, but for the `writer`, and those made of `path` are built again. */
  async changed(path?: string, writer?: Worker): Promise<void> {
    const { files, grants } = this.disk;
    const windows = [...this.windows.values()];
    for (const { worker } of windows) {
      worker.postMessage({ grants } satisfies Order);
      if (path !== undefined && worker !== writer) worker.postMessage({ path, text: files[path] } satisfies Order);
    }
    if (path === undefined) return;
    const affected = windows.filter(({ paths, isBroken }) => isBroken || paths.includes(path));
    await Promise.all(affected.map((each) => this.renew(each)));
  }

  /** The bytes of `root`, optimized, for a program that is shipped. */
  shipped(root: string) {
    return this.builder.shipped(this.disk.files, root);
  }

  private openWindow(root: string, worker: Worker, build: BuildAnswer, files: Files): void {
    const number = ++this.count;
    const screen = this.desk.open(`${number} ${root}`, () => this.end(number));
    const forms = new Map<number, string>();
    const paths = pathsOf(build);
    const opened: WindowProcess = { number, root, worker, screen, version: 0, paths, isBroken: false, forms };
    this.windows.set(number, opened);
    screen.form(FORMS[build.form]);
    const heard = this.listener(worker, (text) => this.desk.note(`${root}: ${text}`));
    worker.onerror = ({ message }) => screen.fail(message);
    worker.onmessage = ({ data }: MessageEvent<Report>) => {
      if ("screen" in data) screen.show(data.screen, data.time);
      else if ("swapped" in data) {
        if (data.error) screen.fail(`${data.error}\nThe version before goes on.`);
        else screen.form(forms.get(data.swapped)!);
        forms.delete(data.swapped);
      } else if ("error" in data) screen.fail(data.error, true);
      else heard(data);
    };
    // An edit while the first build was made.
    if (paths.some((path) => files[path] !== this.disk.files[path])) void this.renew(opened);
    else if (build.form === "linked") void this.improve(opened, build, files);
  }

  private send(to: WindowProcess, build: BuildAnswer): void {
    if (!this.windows.has(to.number)) return;
    to.forms.set(to.version, FORMS[build.form]);
    to.paths = pathsOf(build);
    to.worker.postMessage({ swap: build.parts, version: to.version } satisfies Order);
  }

  private async renew(window: WindowProcess): Promise<void> {
    const version = ++window.version;
    const { files } = this.disk;
    try {
      const build = await this.builder.soon(files, window.root);
      if (version !== window.version) return;
      window.isBroken = false;
      this.noteBuild(window.root, build);
      this.send(window, build);
      if (build.form === "linked") await this.improve(window, build, files);
    } catch (error) {
      if (version !== window.version) return;
      window.isBroken = true;
      window.screen.fail(`${(error as Error).message}\nThe version before goes on.`);
    }
  }

  private async improve(window: WindowProcess, build: BuildAnswer, files: Files): Promise<void> {
    const { version } = window;
    const better = await this.optimize(window.root, build, files);
    if (!better || version !== window.version || !this.windows.has(window.number)) return;
    window.version++;
    this.send(window, better);
  }

  private async optimize(root: string, { digest }: BuildAnswer, files: Files): Promise<BuildAnswer | undefined> {
    try {
      const built = await this.builder.optimized(files, root, digest);
      const [{ size = 0, time } = {}] = built?.made ?? [];
      if (time !== undefined)
        this.desk.note(
          `${root}: optimized as one module in ${duration(time)}, ${kilobytes(size)}, kept for the next start`,
        );
      return built;
    } catch (error) {
      this.desk.note(`${root}: not optimized. ${(error as Error).message}`);
      return undefined;
    }
  }

  private noteBuild(root: string, { form, made }: BuildAnswer): void {
    if (form === "joined") return this.desk.note(`${root}: the optimized module was there already, nothing to compile`);
    const compiled = made.filter(({ time }) => time !== undefined);
    const there = made.length - compiled.length;
    const parts = compiled.map(({ paths, time }) => `compiled ${paths[0]} in ${duration(time!)}`);
    if (there > 0) parts.push(`${there} of ${made.length} modules ${there === 1 ? "was" : "were"} there already`);
    this.desk.note(`${root}: ${parts.join(", ")}, linked`);
  }

  /** Does what a program reports besides its output. */
  private listener(worker: Worker, print: (text: string) => void): (report: Report) => void {
    let refusals = 0;
    return (report) => {
      if ("printed" in report) print(report.printed);
      else if ("wrote" in report) this.disk.write(report.wrote, report.text, worker);
      else if ("refused" in report && ++refusals <= MOST_NOTES) this.desk.note(`refused: ${report.refused}`, true);
    };
  }
}

/** `work`, or the reason why the visitor ended it. */
const unlessEnded = <Value>(signal: AbortSignal, work: Promise<Value>): Promise<Value> =>
  Promise.race([
    work,
    new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))),
  ]);

const pathsOf = ({ parts }: BuildAnswer): string[] => parts.flatMap(({ paths }) => paths);
