// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9319: how a CommonJS program in js2 ends, and Node's globals in it. #9318: the file system of a program without a
// system. Neither a checkout of Node nor a compile: js2's own files run in the Node that runs the tests.
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  commonJsProgram,
  END,
  nodeLibraryScript,
  programOnNodeLibrary,
  nodePartsOf,
} from "../scripts/node-lib/commonjs.mts";
import { NodeLibrary } from "../scripts/node-lib/lib-source.mts";

const runtime = (name: string): string => new NodeLibrary("/none").runtime(name)!;
/** What js2's file `name` exports; `given` are the names that its loader gives it. */
function part(name: string, given: Record<string, unknown> = {}): any {
  const module = { exports: {} };
  new Function("module", ...Object.keys(given), runtime(name))(module, ...Object.values(given));
  return module.exports;
}
afterEach(() => vi.unstubAllGlobals());

describe("#9319 how a program ends", () => {
  /** Runs `script` with a queue for `nextTick`; the answer is what it logs, then what the end was told. */
  function run(
    script: (program: { process: any; log: (text: string) => void; later: (() => void)[]; library: any }) => void,
  ) {
    const log: string[] = [];
    const ticks: (() => void)[] = [];
    const process = Object.assign(new EventEmitter(), { nextTick: (tick: () => void) => ticks.push(tick) });
    const library: any = {
      process,
      builtins: {},
      require: () => ({
        validateInteger(value: unknown) {
          if (!Number.isInteger(value)) throw new TypeError("no whole number");
        },
      }),
      internalBinding: () => ({ exitCodes: { kExceptionInFatalExceptionHandler: 7 } }),
      loadedBindings: {
        task_queue: {
          exports: {
            endEntry() {
              const hasRun = ticks.length > 0;
              while (ticks.length > 0) ticks.shift()!();
              return hasRun;
            },
          },
        },
        timers: { exports: { isWaiting: () => later.length > 0 } },
      },
    };
    vi.stubGlobal("__js2wasm_run_jobs", () => {});
    // What `process.js` has there until the program's first listener.
    Object.assign(process, { emit: () => false });
    part("entry")(Object.assign(library.require, { library }), (exitCode: unknown, ...errors: unknown[]) =>
      log.push(`end ${exitCode} ${errors.map(String).join()}`),
    );
    Reflect.deleteProperty(process, "emit");
    const later: (() => void)[] = [];
    library.enter(() => script({ process, log: (text) => log.push(text), later, library }));
    while (later.length > 0) library.enter(later.shift()!);
    return log;
  }

  it("tells listeners of `exit` once nothing is left to do, and goes on where `beforeExit` starts something", () => {
    const log = run(({ process, log, later }) => {
      process.on("exit", (code: number) => log(`exit ${code}`));
      process.once("beforeExit", () => later.push(() => log("timer")));
      process.nextTick(() => log("tick"));
      log("script");
    });
    expect(log).toEqual(["script", "tick", "timer", "exit 0", "end undefined "]);
  });

  it("ends with the exit code that a listener sets", () => {
    expect(run(({ process }) => process.on("exit", () => (process.exitCode = 3)))).toEqual(["end 3 "]);
  });

  it("ends with an error that nothing catches, after `exit` with the code 1", () => {
    const log = run(({ process, log, later }) => {
      process.on("exit", (code: number) => log(`exit ${code}`));
      later.push(() => log("never"));
      throw new TypeError("bad");
    });
    expect(log).toEqual(["exit 1", "end 1 TypeError: bad"]);
  });

  it("goes on after an error that a listener takes, with the callbacks still in the queue", () => {
    const log = run(({ process, log }) => {
      process.on("uncaughtException", (error: Error, origin: string) => log(`${origin} ${error.message}`));
      process.nextTick(() => log("tick"));
      throw new Error("bad");
    });
    expect(log).toEqual(["uncaughtException bad", "tick", "end undefined "]);
  });

  it("ends where a listener for errors ends the program or throws itself", () => {
    const failing = (listener: (process: any) => void) =>
      run(({ process }) => {
        process.on("uncaughtException", () => listener(process));
        throw new Error("bad");
      });
    expect(failing((process) => process.exit(0))).toEqual(["end 0 "]);
    expect(
      failing(() => {
        throw new Error("worse");
      }),
    ).toEqual(["end 7 Error: worse"]);
  });

  it("tells what an error came from, and those who only watch first", () => {
    const log = run(({ process, log, library }) => {
      process.on("uncaughtException", (_: Error, origin: string) => log(origin));
      process.on("uncaughtExceptionMonitor", (_: Error, origin: string) => log(`monitor ${origin}`));
      library.fail(new Error("lost"), "unhandledRejection");
    });
    expect(log).toEqual(["monitor unhandledRejection", "unhandledRejection", "end undefined "]);
  });

  it("goes on with what an error left undone, where a listener takes that error", () => {
    const log = run(({ process, log, library }) => {
      process.on("uncaughtException", () => log("taken"));
      const callbacks = ["bad", "good"];
      library.runThrough(() => {
        while (callbacks.length > 0) {
          if (callbacks.shift() === "bad") throw new Error("bad");
          log("good");
        }
      });
    });
    expect(log).toEqual(["taken", "good", "end undefined "]);
  });

  it("takes the texts of whole numbers as exit codes, and nothing else", () => {
    expect(run(({ process }) => process.exit("0"))).toEqual(["end 0 "]);
    const log = run(({ process, log }) => {
      process.exitCode = 3;
      for (const code of ["x", 1.5])
        try {
          process.exitCode = code;
        } catch {
          log(`refused ${code}`);
        }
      process.exit(undefined);
    });
    expect(log).toEqual(["refused x", "refused 1.5", "end undefined "]);
  });

  it("tells listeners also where the program put its own `emit` in the place of Node's", () => {
    const log = run(({ process, log }) => {
      const { emit } = process;
      process.emit = (event: string, ...args: unknown[]) => {
        log(event);
        return Reflect.apply(emit, process, [event, ...args]);
      };
    });
    expect(log).toEqual(["beforeExit", "exit", "end undefined "]);
  });

  it("runs nothing after `process.exit`", () => {
    const log = run(({ process, log, later }) => {
      process.on("exit", (code: number) => log(`exit ${code}`));
      later.push(() => log("never"));
      process.nextTick(() => log("never"));
      process.exit(4);
    });
    expect(log).toEqual(["exit 4", "end 4 "]);
  });
});

describe("#9319 Node's globals", () => {
  it("makes each at its first read, lets the program replace it, and names one js2 lacks", () => {
    const asked: string[] = [];
    const requireBuiltin: any = (id: string) => {
      asked.push(id);
      return { js2Made: 1, js2Late: (x: number) => x + 1 };
    };
    requireBuiltin.library = {
      internalBinding: () => {},
      missing: (what: string) => {
        throw new Error(what);
      },
    };
    const names = {
      js2Made: { module: "a" },
      js2Late: { module: "b", isLateLoaded: true, isEnumerable: true },
      js2Replaced: { module: "c" },
      js2Lacks: { isAbsent: true },
    };
    const world = globalThis as any;
    try {
      part("globals")(names, requireBuiltin);
      expect(asked).toEqual([]);
      expect([world.js2Made, world.js2Made, asked.splice(0)]).toEqual([1, 1, ["a"]]);
      const late = world.js2Late;
      expect(asked).toEqual([]);
      expect(late(1)).toBe(2);
      world.js2Replaced = 5;
      expect(world.js2Replaced).toBe(5);
      expect(() => world.js2Lacks).toThrow("the global js2Lacks");
      expect(Object.keys(names).filter((name) => Object.keys(world).includes(name))).toEqual(["js2Late"]);
    } finally {
      for (const name of Object.keys(names)) delete world[name];
    }
  });
});

describe("#9319 a program on a compiled library", () => {
  it("ends as the program that brings Node's modules itself, and finds no other global", () => {
    const main = new URL("fixtures/node-programs/greeting.js", import.meta.url).pathname;
    const library = new NodeLibrary("/none");
    const graph = new Map([[main, new Map()]]);
    const parts = nodePartsOf(library, graph);
    const linesOf = (text: string) => {
      const lines: string[] = [];
      vi.stubGlobal("console", { log: (line: string) => lines.push(line) });
      new Function(text)();
      vi.unstubAllGlobals();
      return lines;
    };
    const before = Object.getOwnPropertyNames(globalThis);
    const apart = linesOf(nodeLibraryScript(library, [], "/w") + programOnNodeLibrary(graph, main, parts));
    expect(apart).toEqual(["hello", `${END}null`]);
    expect(linesOf(commonJsProgram(library, graph, main, "/w", parts))).toEqual(apart);
    expect(Object.getOwnPropertyNames(globalThis)).toEqual(before);
  });
});

describe("#9318 the file system of a program without a system", () => {
  const errno = { ENOENT: -2, EROFS: -30, EBADF: -9 };
  class UVException extends Error {
    constructor(readonly context: { errno: number; syscall: string; path?: string; dest?: string }) {
      super(context.syscall);
    }
  }
  const modules: Record<string, unknown> = {
    "internal/errors": { UVException },
    "internal/bootstrap/realm": {
      internalBinding: () => Object.fromEntries(Object.entries(errno).map(([name, value]) => [`UV_${name}`, value])),
    },
  };
  const queue: (() => void)[] = [];
  const absent = (object: any, names: string[]) =>
    names.forEach((name) => {
      object[name] = () => {
        throw new Error(`absent ${name}`);
      };
    });
  const library = { internalBinding: () => ({ complete: (completion: () => void) => queue.push(completion) }) };
  const requireBuiltin = Object.assign((id: string) => modules[id], { library });
  const binding = part("bindings/fs", { requireBuiltin, absent });
  const errorOf = (action: () => unknown) => {
    try {
      action();
    } catch (error) {
      return (error as UVException).context;
    }
    return undefined;
  };

  it("fails as Node does for a path that is not there", () => {
    const path = "/js2-no-such-directory/file";
    for (const [name, nodes] of [
      ["readdir", () => fs.readdirSync(path)],
      ["unlink", () => fs.unlinkSync(path)],
      ["readlink", () => fs.readlinkSync(path)],
      ["stat", () => fs.statSync(path)],
      ["mkdir", () => fs.mkdirSync(path)],
      ["rename", () => fs.renameSync(path, "/b")],
      ["utimes", () => fs.utimesSync(path, 1, 1)],
    ] as const) {
      let expected: any;
      try {
        nodes();
      } catch (error) {
        expected = error;
      }
      const { errno, syscall } = errorOf(() => binding[name](path, ...(name === "rename" ? ["/b"] : [])))!;
      expect({ name, errno, syscall }).toEqual({ name, errno: expected.errno, syscall: expected.syscall });
    }
    expect(binding.existsSync(path)).toBe(false);
    expect(binding.stat(path, false, undefined, false)).toBeUndefined();
  });

  it("lets nothing be written to its root", () => {
    expect(errorOf(() => binding.mkdir("/new", 0o777, false))?.errno).toBe(errno.EROFS);
    expect(errorOf(() => binding.writeFileUtf8("/new"))?.errno).toBe(errno.EROFS);
    expect(errorOf(() => binding.writeFileUtf8("/new/file"))?.errno).toBe(errno.ENOENT);
  });

  it("answers thrown, as a promise and in a later tick", async () => {
    const promise = binding.unlink("/a", binding.kUsePromises);
    queue.shift()!();
    await expect(promise).rejects.toThrow("unlink");
    const request = Object.assign(new binding.FSReqCallback(), { oncomplete: vi.fn() });
    binding.unlink("/a", request);
    expect(request.oncomplete).not.toHaveBeenCalled();
    queue.shift()!();
    expect(request.oncomplete.mock.calls[0]![0].context.errno).toBe(errno.ENOENT);
  });

  it("has no open file but the three of a process, for which it has no operation", () => {
    expect(errorOf(() => binding.close(7))).toMatchObject({ errno: errno.EBADF, syscall: "close" });
    expect(() => binding.writeString(1, "x")).toThrow("absent operations on a standard stream");
  });
});
