// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Cuts the files of a program with Node's own modules down to what its public modules can reach: a top-level
 * declaration runs only for the names it declares, a statement that only fills in one of those runs with it, and an
 * export nobody takes is left out. `path` needs 8 files of 6,000 lines, and of those three validators and two errors.
 *
 * One thing is assumed of the files: a top-level declaration or assignment does nothing but give its names a value
 * (`const kState = Symbol('state')`), so that it can go with them. Every other rule errs on the side of keeping: names are compared
 * without their scopes, and a module that is passed around whole keeps all its exports.
 */
import { ts } from "../../ts-api.js";
import { type LibraryFile, libraryFacts, moduleLoader } from "./library-file.js";
import { PROCESS } from "./module-names.js";
import { ANY_BINDING, type FileOutline, type ModuleUses, outlineOf, type Unit, type Uses } from "./outline.js";

/** A text that is js2's own: kept whole, and asks for modules of `lib/` as `requireBuiltin('x')`. */
export interface OwnText {
  readonly name: string;
  readonly text: string;
}

/** js2's own part of a program: what every one has, and the bindings that come with who asks for them. */
export interface OwnPart {
  readonly texts: readonly OwnText[];
  /** The `process` of `lib/`: what a member asks for comes with the member. */
  readonly process: string;
  readonly bindingNames: readonly string[];
  /** The text of a binding, or undefined when js2 has none. */
  binding(name: string): string | undefined;
}

export interface CutLibrary {
  readonly files: LibraryFile[];
  /** The bindings that these files and js2's own part ask for. */
  readonly bindings: readonly OwnText[];
}

// runtime/loader.js calls these exports only when the corresponding module loads.
const LOADER_INITIALIZERS = new Map([
  ["internal/dns/utils", "initializeDns"],
  ["internal/util/debuglog", "initializeDebugEnv"],
  ["internal/url", "installObjectURLMethods"],
]);

class Cutter {
  private readonly outlines = new Map<string, FileOutline>();
  private readonly entered = new Set<string>();
  private readonly kept = new Map<string, Set<Unit>>();
  /** What the kept text writes in capitals. */
  private readonly words = new Set<string>();
  private readonly queue: (() => void)[] = [];
  /** By name: what is kept of js2's bindings. */
  readonly bindings = new Map<string, OwnText>();

  constructor(
    files: readonly LibraryFile[],
    private readonly part: OwnPart,
  ) {
    for (const { id, text, standIn } of files) this.outlines.set(id, outlineOf(id, text, moduleLoader(standIn)));
    this.outlines.set(PROCESS, outlineOf(PROCESS, part.process, "requireBuiltin"));
  }

  private take(id: string, unit: Unit): void {
    const kept = this.kept.get(id)!;
    if (kept.has(unit)) return;
    kept.add(unit);
    if (unit.within) this.take(id, unit.within);
    this.queue.push(() => this.reach(id, unit));
  }

  private reach(id: string, unit: Unit): void {
    for (const name of unit.uses.names) this.need(id, name);
    this.use(unit.uses);
  }

  /** What `uses` asks of others than its own file. */
  private use({ words, modules, bindings }: Uses): void {
    for (const word of words) this.say(word);
    for (const [module, members] of modules) this.want(module, members);
    for (const name of bindings.has(ANY_BINDING) ? this.part.bindingNames : bindings) this.ask(name);
  }

  private ask(name: string): void {
    const text = this.bindings.has(name) ? undefined : this.part.binding(name);
    if (text === undefined) return;
    this.bindings.set(name, { name, text });
    // `util` is the name of a module too.
    this.own({ name: `bindings/${name}`, text });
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
    const takesAll = members === "all" || [...outline.itself].some((name) => members.has(name));
    for (const [name, units] of outline.exports)
      if (takesAll || members.has(name)) for (const unit of units) this.take(id, unit);
  }

  private enter(id: string, outline: FileOutline): void {
    if (this.entered.has(id)) return;
    this.entered.add(id);
    this.kept.set(id, new Set());
    for (const unit of outline.effects) this.take(id, unit);
    const initializer = LOADER_INITIALIZERS.get(id);
    if (initializer) for (const unit of outline.exports.get(initializer) ?? []) this.take(id, unit);
    for (const [word, units] of outline.byWord) if (this.words.has(word)) for (const unit of units) this.take(id, unit);
  }

  /** js2's own text, whose uses all count. */
  own({ name, text }: OwnText): void {
    const { effects, units } = outlineOf(name, text, "requireBuiltin");
    for (const { uses } of new Set([...effects, ...units])) this.use(uses);
  }

  run(): void {
    for (let next = this.queue.pop(); next; next = this.queue.pop()) next();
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

/** `files` without what a program that takes `roots` of them, and js2's own part, do not reach. */
export function cutFiles(files: readonly LibraryFile[], roots: ModuleUses, own: OwnPart): CutLibrary {
  const cutter = new Cutter(files, own);
  for (const [id, members] of roots) cutter.want(id, members);
  for (const text of own.texts) cutter.own(text);
  cutter.run();
  return { files: files.flatMap((file) => cutter.result(file) ?? []), bindings: [...cutter.bindings.values()] };
}
