// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Store the inputs to the linker independently. The linker still sees today's libraries and output location.

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { commandBodies, type BodyTranslation } from "./command-bodies.js";
import { commandInputs } from "./command-data.js";
import { run } from "./clang.js";

/** One store per version of the compiler that produces LLVM. */
export interface NativeObjectStore {
  read(question: string): Uint8Array | undefined;
  write(question: string, answer: Uint8Array): void;
}

const hash = (text: string | Uint8Array) => createHash("sha256").update(text).digest("hex");
const checksum = (key: string, bytes: Uint8Array) => createHash("sha256").update(key).update(bytes).digest();

/** What `store` has for `key`, if it is undamaged. */
export function read(store: NativeObjectStore, key: string): Uint8Array | undefined {
  const saved = store.read(key);
  if (!saved || saved.length <= 32) return undefined;
  const bytes = saved.subarray(32);
  return checksum(key, bytes).equals(saved.subarray(0, 32)) ? bytes : undefined;
}

export function write(store: NativeObjectStore, key: string, bytes: Uint8Array): void {
  store.write(key, Buffer.concat([checksum(key, bytes), bytes]));
}

interface Compilation {
  readonly compiler: string;
  readonly system: string;
  readonly invocation: string;
  readonly flags: string[];
  readonly folder: string;
  readonly store: NativeObjectStore;
  readonly output?: string;
  /** (#10862) The library that the program is linked with. */
  readonly library?: Uint8Array;
  /** Whether another module has the data, so that the objects do not depend on it. */
  readonly lacksData?: boolean;
}

export interface ObjectTask {
  readonly args: string[];
  save(): void;
}

interface Plan {
  /** A null slot is the separate data object. Its key changes independently of this plan. */
  readonly modules: (string | null)[];
  readonly runtime: string;
}

/** The runtime needs today's headers. LLVM inputs have no includes, so their keys suffice on a repeat build. */
export function nativeObjects(
  { compiler, system, invocation, flags, folder, store, output, library, lacksData }: Compilation,
  binary: Uint8Array,
  sources: (translate: BodyTranslation) => Record<string, string>,
) {
  const pending: ObjectTask[] = [];
  const tool = hash(JSON.stringify([invocation, flags, ...(library ? [hash(library)] : [])]));
  const inputs = commandInputs(binary, system);
  const question = `plan:${tool}:${inputs.code}`;
  const data = `${tool}:data.ll:${inputs.data}`;
  const previous = read(store, question);
  const object = (key: string) => join(folder, hash(key) + ".o");
  const compile = (key: string, input: string): ObjectTask => ({
    args: [...flags, "-c", input, "-o", object(key)],
    save: () => write(store, key, readFileSync(object(key))),
  });
  const restore = (key: string) => {
    const bytes = read(store, key);
    if (!bytes) return false;
    writeFileSync(object(key), bytes);
    return true;
  };

  const prepare = (key: string, name: string, source: () => string) => {
    if (restore(key)) return;
    const input = join(folder, name);
    writeFileSync(input, source());
    pending.push(compile(key, input));
  };

  let plan: Plan | undefined = previous && JSON.parse(Buffer.from(previous).toString());
  if (plan && plan.modules.every((key) => key === null || restore(key))) {
    if (plan.modules.includes(null)) prepare(data, "data.ll", inputs.source);
  } else {
    const bodyKey = `bodies:${tool}:${hash(output ?? folder)}`;
    const { "runtime.c": runtime, ...modules } = sources(
      commandBodies(
        () => read(store, bodyKey),
        (bytes) => write(store, bodyKey, bytes),
      ),
    );
    const keys = Object.entries(modules).map(([name, text]) => {
      const key = name === "data.ll" ? null : `${tool}:${name}:${hash(text)}`;
      prepare(key ?? data, name, () => text);
      return key;
    });
    plan = { modules: keys, runtime: runtime! };
  }
  const modules = plan.modules.map((key) => object(key ?? data));
  return {
    pending,
    // Independent of the LLVM inputs. Its key is only known after preprocessing.
    runtime() {
      const runtime = join(folder, "runtime.c");
      const input = runtime + ".i";
      writeFileSync(runtime, plan.runtime);
      run(compiler, [...flags, "-E", "-P", runtime, "-o", input]);
      const key = `${tool}:runtime:${hash(readFileSync(input))}`;
      if (!restore(key)) {
        const task = compile(key, input);
        run(compiler, task.args);
        task.save();
      }
      return object(key);
    },
    /** Without `runtime` the modules alone. */
    inputs(runtime?: string) {
      // Large modules can embed data in code objects. Only a separate data slot
      // lets a plan keyed by layout survive edits to the payload.
      if (!previous && (lacksData || !inputs.hasData || plan.modules.includes(null)))
        write(store, question, Buffer.from(JSON.stringify(plan)));
      return runtime ? [...modules, runtime] : modules;
    },
  };
}
