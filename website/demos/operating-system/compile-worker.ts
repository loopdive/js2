// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10099) Compiles programs, and keeps every module under a digest of the sources it was made from. */
import "../../playground/ts-lib-files.js";
import type { Part } from "./instance.js";
import { compileSources } from "./compile.js";
import { type Files, moduleSources, programSources, type Sources, type Unit, unitsOf } from "./linker.js";
import { clear, forget, keep, kept } from "./storage.js";

/** Every file as a module of its own, or all of them as one, which the optimizer sees as a whole. */
export type Form = "linked" | "joined";

export interface BuildRequest {
  readonly id: number;
  readonly files: Files;
  readonly root: string;
  /** With "linked" an optimized program that is kept comes in its place. */
  readonly form: Form;
  /** Whether the page wants the bytes too. */
  readonly withBytes?: boolean;
}

/** A module of the answer, and whether it had to be compiled for it. */
export interface Made {
  readonly paths: readonly string[];
  readonly time?: number;
  readonly size: number;
}

export interface BuildAnswer {
  readonly form: Form;
  readonly parts: readonly Part[];
  readonly made: readonly Made[];
  /** The digest of the program as one module, whichever form this is. */
  readonly digest: string;
  readonly functions: readonly string[];
  readonly bytes?: Uint8Array;
}

/** Vite names this file by its content, so a new compiler has a new name and finds none of the old modules. */
const COMPILER = `${import.meta.url} `;

async function digestOf(sources: Sources): Promise<string> {
  const text = new TextEncoder().encode(JSON.stringify(sources));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", text));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

interface Module {
  readonly module: WebAssembly.Module;
  readonly bytes: Uint8Array;
}

/** What this worker has at hand, by the key under which the browser keeps the bytes. */
const modules = new Map<string, Module>();

const keyOf = (form: Form, digest: string): string => `${COMPILER}${form} ${digest}`;

async function storedModule(key: string): Promise<Module | undefined> {
  const known = modules.get(key);
  if (known) return known;
  const bytes = (await kept("builds", key)) as Uint8Array | undefined;
  return bytes && atHand(key, bytes);
}

function atHand(key: string, bytes: Uint8Array): Module {
  const made = { bytes, module: new WebAssembly.Module(bytes as BufferSource) };
  modules.set(key, made);
  return made;
}

/** So many modules of each form stay. An edit makes one or two. */
const MOST_KEPT = 60;

async function remember(key: string, form: Form, bytes: Uint8Array): Promise<void> {
  const list = `${COMPILER}kept ${form}`;
  const keys = [...(((await kept("builds", list)) as string[] | undefined) ?? []), key];
  const old = keys.splice(0, Math.max(0, keys.length - MOST_KEPT));
  await Promise.all([
    keep("builds", key, bytes),
    keep("builds", list, keys),
    ...old.map((each) => forget("builds", each)),
  ]);
  for (const each of old) modules.delete(each);
}

type MadeModule = Module & { readonly made: Made };

async function moduleOf(sources: Sources, form: Form, paths: readonly string[]): Promise<MadeModule> {
  const key = keyOf(form, await digestOf(sources));
  const stored = await storedModule(key);
  if (stored) return { ...stored, made: { paths, size: stored.bytes.length } };
  const started = performance.now();
  const bytes = await compileSources(sources, form === "joined");
  const time = performance.now() - started;
  await remember(key, form, bytes);
  return { ...atHand(key, bytes), made: { paths, time, size: bytes.length } };
}

const pathsOf = (units: readonly Unit[]): string[] => units.map(({ path }) => path);

async function build({ files, root, form: wanted, withBytes }: BuildRequest): Promise<BuildAnswer> {
  const units = unitsOf(files, root);
  const whole = programSources(units);
  const digest = await digestOf(whole);
  const form = (await storedModule(keyOf("joined", digest))) ? "joined" : wanted;
  const made: MadeModule[] = [];
  if (form === "joined") made.push(await moduleOf(whole, form, pathsOf(units)));
  else for (const unit of units) made.push(await moduleOf(moduleSources(unit), form, [unit.path]));
  return {
    form,
    parts: made.map(({ module, made: { paths } }) => ({ module, paths })),
    made: made.map((each) => each.made),
    digest,
    functions: units[0]!.exports.map(({ name }) => name),
    ...(withBytes && { bytes: made[0]!.bytes }),
  };
}

void clear("builds", COMPILER);

addEventListener("message", async ({ data }: MessageEvent<BuildRequest>) => {
  try {
    postMessage({ id: data.id, answer: await build(data) });
  } catch (error) {
    postMessage({ id: data.id, error: error instanceof Error ? error.message : String(error) });
  }
});
