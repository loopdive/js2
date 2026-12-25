// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Cuts the files of a program with Node's own modules down to what its public modules can reach: a top-level
 * declaration runs only for the names it declares, a statement that only fills in one of those runs with it, and an
 * export nobody takes is left out. `path` needs 8 files of 6,000 lines, and of those three validators and two errors.
 *
 * Every rule here errs on the side of keeping: names are compared without their scopes, and a module that is passed
 * around whole keeps all its exports.
 */
import { ts } from "../ts-api.js";
import { type LibraryFile, libraryFacts } from "./library-file.js";
import { type FileOutline, outlineOf, type Unit } from "./outline.js";

/** A text that is js2's own: kept whole, and asks for modules of `lib/` as `requireBuiltin('x')`. */
export interface OwnText {
  readonly name: string;
  readonly text: string;
}

class Cutter {
  private readonly outlines = new Map<string, FileOutline>();
  private readonly entered = new Set<string>();
  private readonly kept = new Map<string, Set<Unit>>();
  /** What the kept text writes in capitals. */
  private readonly words = new Set<string>();
  private readonly queue: (() => void)[] = [];

  constructor(files: readonly LibraryFile[]) {
    for (const { id, text } of files) this.outlines.set(id, outlineOf(id, text));
  }

  private take(id: string, unit: Unit): void {
    const kept = this.kept.get(id)!;
    if (kept.has(unit)) return;
    kept.add(unit);
    if (unit.within) this.take(id, unit.within);
    this.queue.push(() => this.reach(id, unit));
  }

  private reach(id: string, unit: Unit): void {
    const { uses } = unit;
    for (const word of uses.words) this.say(word);
    for (const name of uses.names) this.need(id, name);
    for (const [module, members] of uses.modules) this.want(module, members);
  }

  /** An error's text is there when its code is written anywhere: `new ERR_X()`, `codes: { ERR_X }`, `E`'s own callers. */
  private say(word: string): void {
    if (this.words.has(word)) return;
    this.words.add(word);
    for (const id of this.entered)
      for (const unit of this.outlines.get(id)!.byWord.get(word) ?? []) this.take(id, unit);
  }

  private need(id: string, name: string): void {
    for (const unit of this.outlines.get(id)!.byName.get(name) ?? []) this.take(id, unit);
  }

  /** `members` of the module `id`, all of them for `"all"`. */
  want(id: string, members: ReadonlySet<string> | "all"): void {
    const outline = this.outlines.get(id);
    if (!outline) return;
    this.enter(id, outline);
    for (const [name, unit] of outline.exports) if (members === "all" || members.has(name)) this.take(id, unit);
  }

  private enter(id: string, outline: FileOutline): void {
    if (this.entered.has(id)) return;
    this.entered.add(id);
    this.kept.set(id, new Set());
    for (const unit of outline.effects) this.take(id, unit);
    for (const [word, units] of outline.byWord) if (this.words.has(word)) for (const unit of units) this.take(id, unit);
  }

  /** js2's own text, whose uses all count. */
  own({ name, text }: OwnText): void {
    const { effects, units } = outlineOf(name, text, "requireBuiltin");
    for (const { uses } of new Set([...effects, ...units])) {
      for (const word of uses.words) this.say(word);
      for (const [module, members] of uses.modules) this.want(module, members);
    }
  }

  run(): void {
    for (let next = this.queue.pop(); next; next = this.queue.pop()) next();
  }

  /** How much is kept, which tells whether another round of {@link own} found something. */
  get size(): number {
    return [...this.kept.values()].reduce((sum, units) => sum + units.size, 0);
  }

  result(file: LibraryFile): LibraryFile | undefined {
    const kept = this.kept.get(file.id);
    if (!kept) return undefined;
    const outline = this.outlines.get(file.id)!;
    const cuts = outline.units.filter((unit) => !kept.has(unit)).map(({ range }) => range);
    const within = (cut: ts.TextRange) =>
      cuts.some((other) => other !== cut && other.pos <= cut.pos && cut.end <= other.end);
    let text = "";
    let from = 0;
    for (const cut of cuts.filter((cut) => !within(cut)).sort((a, b) => a.pos - b.pos)) {
      text += file.text.slice(from, cut.pos);
      from = cut.end;
    }
    return libraryFacts(file.id, text + file.text.slice(from), file.standIn);
  }
}

/** `files` without what the modules `roots`, whose every export is public, and `own` do not reach. */
export function cutFiles(
  files: readonly LibraryFile[],
  roots: readonly string[],
  own: readonly OwnText[],
): LibraryFile[] {
  const cutter = new Cutter(files);
  for (const id of roots) cutter.want(id, "all");
  for (let before = -1; before !== cutter.size; ) {
    before = cutter.size;
    for (const text of own) cutter.own(text);
    cutter.run();
  }
  return files.flatMap((file) => cutter.result(file) ?? []);
}
