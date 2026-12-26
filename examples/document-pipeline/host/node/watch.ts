// Hands over every file that is new in a folder, once it is written to its end.
import { readdirSync, statSync, watch, type FSWatcher } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

/** The size of `file` when it has stopped growing, or undefined when it is no file (any more). */
async function settledSize(file: string, pause: number): Promise<number | undefined> {
  for (let before = -1; ; await wait(pause)) {
    const stats = statSync(file, { throwIfNoEntry: false });
    if (!stats?.isFile()) return undefined;
    if (stats.size === before) return stats.size;
    before = stats.size;
  }
}

/** Calls `take` for each file in `folder`, those that are there already first, and again for a file that changes. */
export function watchFolder(folder: string, take: (name: string) => Promise<void>, pause = 100): FSWatcher {
  const underWay = new Set<string>();
  const consider = async (name: string): Promise<void> => {
    if (name.startsWith(".") || underWay.has(name)) return;
    underWay.add(name);
    try {
      if ((await settledSize(join(folder, name), pause)) !== undefined) await take(name);
    } finally {
      underWay.delete(name);
    }
  };
  const watcher = watch(folder, (_, name) => void (name && consider(name)));
  for (const name of readdirSync(folder)) void consider(name);
  return watcher;
}
