import { type Catalog, type Pipeline, problemsOf, shapesAlong, type Step, type StepRun } from "../host/pipeline.ts";
import { el, Part } from "./part.ts";

export interface EditorState {
  pipeline: Pipeline;
  catalog: Catalog;
  runs: StepRun[];
}

/** Shows and changes a pipeline. It gives the changed pipeline and does not keep one of its own. */
export class PipelineEditor extends Part<EditorState> {
  protected readonly styles = `
    ol { list-style: none; }
    li { background: var(--panel); border-radius: 4px; padding: .75rem; }
    .shape { display: block; padding: .3rem .75rem; }
    .head { display: flex; gap: .5rem; align-items: baseline; justify-content: space-between; }
    .head b { font-weight: 600; overflow-wrap: anywhere; }
    .tools { display: flex; flex-wrap: wrap; gap: .4rem; margin-top: .5rem; align-items: center; }
    .tools button { min-width: 44px; }
    .tools label { margin: 0 auto 0 0; display: flex; align-items: center; gap: .4rem; min-height: 44px; font-weight: 400; }
    input { width: 20px; height: 20px; accent-color: var(--slate); }
    summary { cursor: pointer; font-size: .875rem; padding-top: .5rem; }
    select { width: 100%; margin-top: .75rem; }
    .problems { list-style: none; margin-top: .75rem; color: var(--red); font-weight: 600; }
  `;

  protected draw({ pipeline, catalog, runs }: EditorState) {
    const along = shapesAlong(pipeline, catalog);
    const change = (steps: Step[]) => this.tell({ ...pipeline, steps });
    const shape = (name: string) => el("small", { className: "shape" }, `↓ ${name}`);
    const steps = pipeline.steps.flatMap((step, index) => [
      this.drawStep(step, index, catalog, runs[index], pipeline.steps, change),
      shape(along[index + 1]!),
    ]);
    const add = el("select", { ariaLabel: "Add a module" }, el("option", { value: "" }, "Add a module…"));
    for (const [name, { does }] of Object.entries(catalog))
      add.append(el("option", { value: name }, `${name}: ${does}`));
    add.onchange = () => {
      const { takes, asks } = catalog[add.value]!;
      const fitting = along.lastIndexOf(takes);
      const place = fitting < 0 ? pipeline.steps.length : fitting;
      change(pipeline.steps.toSpliced(place, 0, { module: add.value, ...(asks && { model: "reader" }) }));
    };
    const problems = problemsOf(pipeline, catalog).map((problem) => el("li", {}, problem));
    return [
      el("h2", {}, "Pipeline"),
      shape(pipeline.takes),
      el("ol", {}, ...steps),
      add,
      el("ul", { className: "problems", role: "status" }, ...problems),
    ];
  }

  private drawStep(
    step: Step,
    index: number,
    catalog: Catalog,
    run: StepRun | undefined,
    steps: Step[],
    change: (steps: Step[]) => void,
  ) {
    const tool = (sign: string, name: string, enabled: boolean, onclick: () => void) =>
      el("button", { type: "button", ariaLabel: `${name} ${step.module}`, disabled: !enabled, onclick }, sign);
    const without = steps.toSpliced(index, 1);
    const moveTo = (place: number) => change(without.toSpliced(place, 0, step));
    const granted = el("input", { type: "checkbox", checked: step.model !== undefined });
    granted.onchange = () => {
      const { model: _, ...rest } = step;
      change(steps.with(index, granted.checked ? { ...rest, model: "reader" } : rest));
    };
    return el(
      "li",
      {},
      el(
        "div",
        { className: "head" },
        el("b", {}, step.module),
        el("small", {}, run ? `${run.milliseconds.toFixed(1)} ms` : ""),
      ),
      el("small", {}, catalog[step.module]?.does ?? ""),
      el(
        "div",
        { className: "tools" },
        el("label", {}, granted, "may ask the model"),
        tool("↑", "Move up", index > 0, () => moveTo(index - 1)),
        tool("↓", "Move down", index < steps.length - 1, () => moveTo(index + 1)),
        tool("×", "Remove", true, () => change(without)),
      ),
      ...(run
        ? [el("details", {}, el("summary", {}, "What it gave"), el("pre", {}, JSON.stringify(run.value, null, 2)))]
        : []),
    );
  }
}
