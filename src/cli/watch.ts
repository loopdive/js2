// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { DirectoryWatches } from "./directory-watches.js";
import type { CompileOptions } from "../index.js";
import { watchResolver, type ResolvedProject } from "../project-resolution.js";

// Watch directories so replacing a file by rename keeps working. An output file or a cache write may
// trigger a check too. Only a change to the resolved inputs can trigger another build.
export async function watchProject(
  entry: string,
  optionsFor: (source: string) => CompileOptions,
  build: (project: ResolvedProject) => Promise<boolean>,
): Promise<never> {
  let dirty = false;
  let wake: (() => void) | undefined;
  function changed() {
    dirty = true;
    wake?.();
  }
  const watching = new DirectoryWatches(changed);
  const resolveProject = watchResolver();

  let previous: ResolvedProject | undefined;
  let lastError: string | undefined;
  let success = false;
  for (;;) {
    dirty = false;
    watching.subscribe(dirname(entry));
    let project: ResolvedProject | undefined;
    try {
      project = resolveProject(entry, optionsFor(readFileSync(entry, "utf8")));
      const dirs = new Set([dirname(entry)]);
      for (const file of project.fileKeys.keys()) dirs.add(dirname(file));
      watching.follow(dirs);

      if (!isDeepStrictEqual(project, previous)) {
        success = await build(project);
        console.error(success ? "watch: build complete" : "watch: build failed");
      }
      lastError = undefined;
    } catch (error) {
      success = false;
      const message = error instanceof Error ? error.message : String(error);
      if (message !== lastError) console.error(`error: ${message}\nwatch: build failed`);
      lastError = message;
    }

    // A thrown build error must also wait for an edit. A missing entry has no snapshot,
    // so restoring it always retries, even when its text is the same as before.
    previous = project;

    // Events during an asynchronous build request one follow-up check. Recheck occasionally even
    // without events for changes outside subscribed directories (e.g. a missing nested import).
    if (!dirty) {
      await new Promise<void>((done) => {
        const timer = setTimeout(done, success && !watching.polling ? 10000 : 500);
        wake = () => {
          clearTimeout(timer);
          done();
        };
      });
      wake = undefined;
    }
    await delay(20);
  }
}
