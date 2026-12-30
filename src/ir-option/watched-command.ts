// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9375) An unchanged command interface can keep the checks made before erasure. Only the producer
// knows which edits leave that interface alone. The following analysis still sees the new sources.
import { preparedValidationEnabled } from "../shared/contracts/prepared-validation.js";
import { withBlanks } from "../deadcode-elide.js";
import { moveStartup, startupSuffix } from "./javascript-program.js";
import { normalizeMultiFileName } from "../checker/multi-file-paths.js";
import { watchedProgram, watchProgramGraph } from "../ir/prepared-program/watched-program.js";
import { sameNumericCommand, numericSnapshots } from "../ir/prepared-program/numeric-program.js";
import { isWasiCommand } from "../target-profile.js";
import type { CommandPreparation, IrPathProgram } from "./compile.js";

type Plan = Exclude<Awaited<ReturnType<CommandPreparation>>, { success: boolean }>;

function checkedCommand(given: IrPathProgram, plan: Plan) {
  const { files, entry } = plan.javaScript;
  if (
    plan.diagnostics.length ||
    plan.laterWarnings.length ||
    plan.component ||
    plan.library ||
    plan.texts ||
    plan.joinSources ||
    plan.onCompiledLibrary ||
    plan.hasBridgeEntry ||
    plan.exportsJobs ||
    plan.hasMain ||
    entry !== given.entry ||
    plan.entry !== entry ||
    Object.keys(files).length !== Object.keys(given.files).length
  )
    return;
  const appended: string[] = [];
  for (const name of Object.keys(files)) {
    const text = given.files[name];
    if (text === undefined || !/\.m?js$/.test(name)) return;
    if (files[name] === text) continue;
    if (files[name] !== text + startupSuffix) return;
    appended.push(name);
  }
  return { plan, appended, checked: loweredTexts(given.files, appended) };
}

// The reachability pass replaces the unused startup declaration with an empty statement.
// Reuse this elision only if its exact result reached the producer last time. Decimal operands
// cannot introduce a use of the declaration. No edits to user declarations are accepted here.
const elided = withBlanks(startupSuffix, [{ start: 1, end: startupSuffix.length - 1, text: ";" }]);
function loweredTexts(input: IrPathProgram["files"], appended: readonly string[]) {
  if (!appended.length) return input;
  const files = { ...input };
  for (const name of appended) files[name] += elided;
  return files;
}

type Graph = NonNullable<typeof watchedProgram>;
type Snapshot = {
  source: NonNullable<ReturnType<typeof numericSnapshots.get>>;
  appended: string[];
  plan: Omit<Plan, "javaScript" | "forms" | "undefine" | "nameOf">;
};

export interface CommandStore {
  read(): Snapshot | undefined;
  write(snapshot: Snapshot): void;
}

const plans = new WeakMap<Graph, NonNullable<ReturnType<typeof checkedCommand>>>();
const stores = new WeakMap<Graph, CommandStore>();

/** One CLI invocation. Only a successful compilation can offer a new template.
 * A hit need not write it back. Literal updates are relative to the original source. */
export function storeCommandGraph(key: Uint8Array, store: CommandStore) {
  watchProgramGraph(key);
  const graph = watchedProgram!;
  stores.set(graph, store);
  return (success: boolean) => {
    try {
      const current = plans.get(graph);
      const source = numericSnapshots.get(graph);
      if (!success || !current || !source || !stores.has(graph)) return;
      const {
        checked,
        appended,
        plan: { javaScript, forms, undefine, nameOf, ...plan },
      } = current;
      if (sameNumericCommand(plan.entry, checked, checked)) store.write({ source, appended, plan });
    } finally {
      watchProgramGraph(undefined);
    }
  };
}

type Locator = (files: IrPathProgram["files"]) => Plan["undefine"];

/** The checked command has only JavaScript files, without renaming or defines.
 * Rebuild the three location functions from the current graph, never serialize them. */
function restored(graph: Graph, given: IrPathProgram, locate: Locator) {
  const snapshot = stores.get(graph)?.read();
  if (!snapshot) return;
  const { source, appended, plan } = snapshot;
  const checked = loweredTexts(given.files, appended);
  const previous = Object.fromEntries(source.files.map((file) => ["./" + file.name, file.text]));
  numericSnapshots.set(graph, source);
  if (!sameNumericCommand(given.entry, previous, checked)) {
    numericSnapshots.delete(graph);
    return;
  }
  stores.delete(graph);
  const names = new Map(Object.keys(given.files).map((name) => [normalizeMultiFileName(name), name]));
  const nameOf = (file: string) => names.get(normalizeMultiFileName(file))!;
  const javaScript = moveStartup(
    { entry: given.entry, resolutions: given.resolutions, nameOf },
    given.files,
    appended,
    checked,
  );
  return { ...plan, javaScript, forms: [javaScript.origins, new Map()], nameOf, undefine: locate(given.files) };
}

export function watchedPreparation(prepare: CommandPreparation, locate: Locator): CommandPreparation {
  return async (given, options, thread, mayBeOnLibrary) => {
    const graph = watchedProgram;
    const run = () => prepare(given, options, thread, mayBeOnLibrary);
    if (
      !graph ||
      preparedValidationEnabled() ||
      !mayBeOnLibrary ||
      thread.isThread ||
      thread.library ||
      options.define ||
      options.checkTypes ||
      options.sourceMap ||
      options.component ||
      options.wit ||
      options.webgpu ||
      !isWasiCommand(options)
    )
      return run();

    const previous = plans.get(graph);
    if (!previous) {
      const saved = restored(graph, given, locate);
      if (saved) return saved;
    }
    if (previous) {
      const { plan, appended } = previous;
      const checked = loweredTexts(given.files, appended);
      if (sameNumericCommand(given.entry, previous.checked, checked)) {
        const javaScript = moveStartup(plan.javaScript, given.files, appended, checked);
        const current: Plan = { ...plan, javaScript, forms: [javaScript.origins, new Map()] };
        plans.set(graph, { plan: current, appended, checked });
        return current;
      }
    }
    plans.delete(graph);
    const plan = await run();
    const checked = !("success" in plan) && checkedCommand(given, plan);
    if (checked) plans.set(graph, checked);
    return plan;
  };
}
