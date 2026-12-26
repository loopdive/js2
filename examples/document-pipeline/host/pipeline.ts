// Runs a document through the steps of a pipeline. Knows no platform: Node and the browser both hand in how to call a
// module and how to ask a model.

/** What a module asks a model; only the host talks to one. */
export interface Question {
  task: string;
  document: string;
  fields: string[];
}
export type Value = Record<string, unknown>;
export interface Message {
  value: Value;
  /** The model's answer to the question that this module returned for the same value. */
  answer?: string;
}
export type Reply = { value: Value } | { ask: Question };

export interface ModuleFacts {
  takes: string;
  gives: string;
  asks: boolean;
  does: string;
}
export type Catalog = Record<string, ModuleFacts>;
/** The properties a value of this name must have, with their `typeof`. */
export type Shapes = Record<string, Record<string, string>>;

export interface Step {
  module: string;
  /** The model this step may ask. Without it, a question ends the run. */
  model?: string;
  /** The run ends before this step, successfully, for a value with other properties. */
  only?: Value;
}
export interface Pipeline {
  takes: string;
  steps: Step[];
}

export interface Host {
  call(module: string, message: Message): Promise<Reply>;
  ask(model: string, question: Question): Promise<string>;
  /** Told after every step that ran. */
  onStep?(run: StepRun): void;
}
export interface StepRun {
  step: Step;
  /** What the step gave. */
  value: Value;
  milliseconds: number;
}

/** The shape that a value has before each step, and after the last one. */
export function shapesAlong({ takes, steps }: Pipeline, catalog: Catalog): string[] {
  const along = [takes];
  for (const { module } of steps) along.push(catalog[module]?.gives ?? along.at(-1)!);
  return along;
}

/** What is wrong with a pipeline before anything runs: unknown modules, steps that do not fit, missing models. */
export function problemsOf(pipeline: Pipeline, catalog: Catalog): string[] {
  const along = shapesAlong(pipeline, catalog);
  return pipeline.steps.flatMap(({ module, model }, index) => {
    const facts = catalog[module];
    if (!facts) return [`There is no module "${module}".`];
    const problems: string[] = [];
    if (facts.takes !== along[index]) problems.push(`"${module}" takes "${facts.takes}", but gets "${along[index]}".`);
    if (facts.asks && !model) problems.push(`"${module}" asks a model, but the pipeline grants it none.`);
    return problems;
  });
}

/** The first property of `shape` that `value` lacks, as "number total". */
export function missingFrom(value: Value, shape: Record<string, string>): string | undefined {
  const missing = Object.entries(shape).find(([property, type]) => typeof value?.[property] !== type);
  return missing && `${missing[1]} "${missing[0]}"`;
}

function assertShape(value: Value, shape: Record<string, string>, giver: string): void {
  const missing = missingFrom(value, shape);
  if (missing) throw new TypeError(`${giver} gave no ${missing}`);
}

async function runStep({ module, model }: Step, value: Value, host: Host): Promise<Value> {
  let reply = await host.call(module, { value });
  if ("ask" in reply) {
    if (!model) throw new Error(`"${module}" asked a model without being allowed to`);
    reply = await host.call(module, { value, answer: await host.ask(model, reply.ask) });
  }
  if ("ask" in reply) throw new Error(`"${module}" asked a second time`);
  return reply.value;
}

export async function run(
  pipeline: Pipeline,
  start: Value,
  { catalog, shapes, ...host }: Host & { catalog: Catalog; shapes: Shapes },
): Promise<Value> {
  const problems = problemsOf(pipeline, catalog);
  if (problems.length > 0) throw new Error(problems.join("\n"));
  assertShape(start, shapes[pipeline.takes]!, "the host");
  let value = start;
  for (const step of pipeline.steps) {
    if (Object.entries(step.only ?? {}).some(([property, wanted]) => value[property] !== wanted)) break;
    const before = performance.now();
    value = await runStep(step, value, host);
    assertShape(value, shapes[catalog[step.module]!.gives]!, `"${step.module}"`);
    host.onStep?.({ step, value, milliseconds: performance.now() - before });
  }
  return value;
}
