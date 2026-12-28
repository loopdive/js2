// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10099) Puts the terminal, the files and the windows on the page. */
import { duration, load } from "../../public/shared/demo.js";
import { element, kilobytes } from "../../public/shared/element.js";
import { Disk } from "./disk.js";
import { FilesView } from "./files-view.js";
import { type Desk, Kernel, type Screen } from "./kernel.js";
import { programName } from "./paths.js";
import processWorker from "./process-worker.ts?worker&url";
import { Shell } from "./shell.js";
import { shippedPage } from "./shipping.js";
import { Terminal } from "./terminal.js";

const byId = (id: string): HTMLElement => document.getElementById(id)!;

const MOST_NOTES = 40;

/** How many pictures the time on a window is the median of. */
const TIMED = 15;

const desk: Desk = {
  note(text, isRefusal = false) {
    const notes = byId("notes");
    notes.prepend(element("li", { className: isRefusal ? "bad" : "", textContent: text }));
    while (notes.childElementCount > MOST_NOTES) notes.lastChild!.remove();
  },
  open(title, onClose) {
    const picture = element("pre");
    const form = element("span");
    const speed = element("span", { className: "speed" });
    const problem = element("p", { className: "problem", role: "alert", hidden: true });
    const close = element("button", { type: "button", textContent: "Close", onclick: onClose });
    const bar = element("div", { className: "bar" }, element("strong", { textContent: title }), speed, form, close);
    const node = element("div", { className: "window" }, bar, problem, picture);
    byId("windows").append(node);
    let times: number[] = [];
    let hasStopped = false;
    const screen: Screen = {
      show(text, time) {
        picture.textContent = text;
        if (hasStopped) problem.hidden = true;
        hasStopped = false;
        times.push(time);
        if (times.length < TIMED) return;
        speed.textContent = `${duration(times.sort((a, b) => a - b)[TIMED >> 1]!)} per picture`;
        times = [];
      },
      form(text) {
        form.textContent = text;
        speed.textContent = "";
        problem.hidden = true;
        times = [];
      },
      fail(message, isStopped = false) {
        hasStopped = isStopped;
        problem.textContent = message;
        problem.hidden = false;
      },
      close: () => node.remove(),
    };
    return screen;
  },
};

function download(name: string, text: string): void {
  const href = URL.createObjectURL(new Blob([text], { type: "text/html" }));
  element("a", { href, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
}

async function main(): Promise<void> {
  const disk: Disk = await Disk.open((path, writer) => {
    files.refresh(path);
    void kernel.changed(path, writer);
  });
  const kernel = new Kernel(disk, desk);

  async function ship(root: string, given: readonly string[]): Promise<string> {
    const texts = Object.fromEntries(given.map((path) => [path, disk.text(path)]));
    const [{ bytes, parts, functions }, worker] = await Promise.all([
      kernel.shipped(root),
      load(processWorker).then((response) => response.text()),
    ]);
    const { paths } = parts[0]!;
    const grants = Object.fromEntries(paths.map((path) => [path, disk.grants[path] ?? []]));
    const isWindow = functions.includes("frame");
    const page = shippedPage({ root, bytes, paths, isWindow, files: texts, grants, worker });
    const name = `${programName(root)}.html`;
    download(name, page);
    return `${name}: ${kilobytes(page.length)}, of which the program is ${kilobytes(bytes.length)}. It runs without js2 and this page.`;
  }

  const shell = new Shell(disk, kernel, {
    print: (text, isError) => terminal.print(text, isError ? "bad" : ""),
    clear: () => terminal.clear(),
    edit: (path) => void files.edit(path),
    ship,
    async reset() {
      await Disk.reset();
      location.reload();
    },
  });
  const terminal = new Terminal(byId("terminal"), {
    run(line) {
      files.save();
      return shell.run(line);
    },
    interrupt: () => shell.interrupt(),
    completions: (line) => shell.completions(line),
  });
  const files = new FilesView(
    byId("files"),
    () => disk,
    (path) => {
      if (path.startsWith("bin/")) void terminal.enter(programName(path));
    },
  );

  terminal.print("Type help, or choose a command above. The first one waits for the compiler.");
  for (const button of document.querySelectorAll<HTMLButtonElement>("#tries button")) {
    button.disabled = false;
    button.addEventListener("click", () => {
      files.save();
      const { file, from, to } = button.dataset;
      if (file === undefined) return void terminal.enter(button.textContent!);
      const text = disk.text(file);
      if (from !== undefined && text.includes(from))
        disk.write(
          file,
          text.replace(from, () => to!),
        );
      void files.edit(file);
    });
  }
  await files.edit("lib/shade.ts");
}

main().catch((error: Error) => {
  byId("terminal").textContent = error.message;
});
