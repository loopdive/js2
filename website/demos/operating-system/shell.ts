// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10099) Reads command lines: programs of the disk in pipes, and what only the system can do. */
import type { Disk } from "./disk.js";
import type { Kernel } from "./kernel.js";
import { checkPath, programName } from "./paths.js";
import { type Permission, PERMISSIONS } from "./permissions.js";

const HELP = `Programs are the files in bin/. Run one by its name:
  donut                                pictures in a window
  prices                               TypeScript with a JavaScript and a Python module
  cat home/notes.txt | words           the output of one is the input of the next
  echo 3 4 8 | average > home/a.txt    and a file takes the last

The system itself knows:
  edit FILE            open a file in the editor, a new one too
  allow FILE read      let a file's code read files (or write, or time); deny takes it back
  ps, kill NUMBER      programs in windows
  ship PROGRAM FILE …  download a program as one HTML file, with the files it needs
  rm FILE, clear, reset, help`;

export interface ShellPage {
  print(text: string, isError?: boolean): void;
  clear(): void;
  edit(path: string): void;
  ship(root: string, files: readonly string[]): Promise<string>;
  reset(): Promise<void>;
}

interface Stage {
  readonly name: string;
  readonly args: readonly string[];
}

type Command = (args: readonly string[]) => string | void | Promise<string | void>;

/** Words, texts in quotes, and the signs between commands. */
function wordsOf(line: string): string[] {
  const words = line.match(/"[^"]*"|'[^']*'|[|>]|[^\s|>]+/g) ?? [];
  return [...words];
}

const plain = (word: string): string => word.replace(/^(["'])(.*)\1$/, "$2");

export function parseLine(line: string): { stages: Stage[]; target?: string } {
  const words = wordsOf(line);
  const at = words.indexOf(">");
  const target = at < 0 ? undefined : words[at + 1];
  if (at >= 0 && (target === undefined || words.length > at + 2)) throw new Error("after > comes one file");
  const stages: string[][] = [[]];
  for (const word of at < 0 ? words : words.slice(0, at))
    if (word === "|") stages.push([]);
    else stages.at(-1)!.push(plain(word));
  if (stages.some((stage) => stage.length === 0)) throw new Error("a program is missing beside |");
  return {
    stages: stages.map(([name, ...args]) => ({ name: name!, args })),
    ...(target !== undefined && { target: plain(target) }),
  };
}

export class Shell {
  private stop: AbortController | undefined;

  constructor(
    private readonly disk: Disk,
    private readonly kernel: Kernel,
    private readonly page: ShellPage,
  ) {}

  /** Ends the programs of the line that runs. */
  interrupt(): void {
    this.stop?.abort(new Error("stopped"));
  }

  async run(line: string): Promise<void> {
    if (line.trim() === "") return;
    const stop = (this.stop = new AbortController());
    try {
      const { stages, target } = parseLine(line);
      const command = this.commands[stages[0]!.name];
      if (command && (stages.length > 1 || target)) throw new Error(`${stages[0]!.name} cannot be in a pipe`);
      if (target) checkPath(target);
      const output = command ? await command(stages[0]!.args) : await this.pipe(stages, stop.signal);
      if (target) this.disk.write(target, output ?? "");
      else if (output) this.page.print(output);
    } catch (error) {
      this.page.print((error as Error).message, true);
    } finally {
      this.stop = undefined;
    }
  }

  /** What could follow the last word of `line`. */
  completions(line: string): string[] {
    const last = /[^\s|>]*$/.exec(line)![0];
    const before = line.slice(0, line.length - last.length).trim();
    const isCommand = before === "" || before.endsWith("|");
    const names = isCommand ? [...this.programs.keys(), ...Object.keys(this.commands)] : this.disk.paths;
    return names.filter((name) => name.startsWith(last)).sort();
  }

  /** The files in bin/ by the name that runs them. */
  private get programs(): Map<string, string> {
    const paths = this.disk.paths.filter((path) => path.startsWith("bin/"));
    return new Map(paths.map((path) => [programName(path), path]));
  }

  private program(name: string | undefined): string {
    const path = this.programs.get(name ?? "");
    if (!path) throw new Error(name ? `${name}: no such program. Type help` : "which program?");
    return path;
  }

  private async pipe(stages: readonly Stage[], signal: AbortSignal): Promise<string> {
    let text = "";
    for (const { name, args } of stages) {
      const print = (line: string): void => this.page.print(line);
      const output = await this.kernel.run(this.program(name), args, text, { print, signal });
      if (output === undefined && stages.length > 1)
        throw new Error(`${name} has a window and gives nothing to a pipe`);
      text = output ?? "";
    }
    return text;
  }

  private permit([path, permission]: readonly string[], isAllowed: boolean): string {
    if (!PERMISSIONS.includes(permission as Permission)) throw new Error(`which permission? ${PERMISSIONS.join(", ")}`);
    this.disk.allow(path!, permission as Permission, isAllowed);
    return `${path} ${isAllowed ? "may" : "may not"} use: ${permission}`;
  }

  private readonly commands: Readonly<Record<string, Command | undefined>> = Object.assign(Object.create(null), {
    help: () => HELP,
    clear: () => this.page.clear(),
    reset: () => this.page.reset(),
    edit: ([path = ""]: readonly string[]) => {
      if (!Object.hasOwn(this.disk.files, path)) this.disk.write(path, "");
      this.page.edit(path);
    },
    rm: ([path = ""]: readonly string[]) => this.disk.remove(path),
    allow: (args: readonly string[]) => this.permit(args, true),
    deny: (args: readonly string[]) => this.permit(args, false),
    ps: () =>
      this.kernel.running.map(({ number, root }) => `${number}  ${root}`).join("\n") || "no program has a window",
    kill: ([number]: readonly string[]) => this.kernel.end(Number(number)),
    ship: ([name, ...files]: readonly string[]) => this.page.ship(this.program(name), files),
  });
}
