// Starts one of the builds of the program. scripts/module-sandbox/build.mts makes them and describes them in index.json.
// Every build answers calls of the app's functions, which take and return numbers.

/** `read` gives the bytes of a file of the folder `builds`. */
const START = {
  /** The source files as they are, without js2. */
  async javascript() {
    const app = await import("./program/app.js");
    return (name, ...numbers) => app[name](...numbers);
  },

  /** Every box is a module of its own. This code connects them, and gives each only what index.json lists for it. */
  async separate({ exports, builds }, read) {
    const started = new Map();
    let app;
    for (const { name, file, imports } of builds.separate.files) {
      const given = {};
      for (const { module, name: imported } of imports) {
        given[module] ??= {};
        given[module][imported] = started.get(module)[imported];
      }
      const { instance } = await WebAssembly.instantiate(await read(file), given);
      app = instance.exports;
      started.set(name, { ...started.get(name), ...app });
    }
    return throughMessages(app, exports);
  },

  /** The same boxes in one module, which connects them itself. */
  async joined({ exports, builds }, read) {
    const { instance } = await WebAssembly.instantiate(await read(builds.joined.files[0].file));
    return throughMessages(instance.exports, exports);
  },

  /** One module with one memory. */
  async merged({ builds }, read) {
    const { instance } = await WebAssembly.instantiate(await read(builds.merged.files[0].file));
    return (name, ...numbers) => instance.exports[name](...numbers);
  },
};

export const startBuild = (build, index, read) => START[build](index, read);

/** Boxes exchange messages, lists of numbers, and the host speaks to the app the same way (src/isolate/membrane.ts). */
function throughMessages(app, exports) {
  const LIST = 7;
  const NUMBER = 5;
  const IS_NUMBER = -1;
  const text = (length) => Array.from({ length }, () => String.fromCharCode(app.hostTake())).join("");
  return (name, ...numbers) => {
    const message = [LIST, numbers.length, ...numbers.flatMap((number) => [NUMBER, number])];
    app.hostBegin();
    app.hostPut(message.length);
    for (const part of message) {
      app.hostPut(IS_NUMBER);
      app.hostPut(part);
    }
    app.hostEnd();
    app[`export${exports.indexOf(name)}`]();
    const [succeeded, ...answer] = Array.from({ length: app.hostTake() }, () => {
      const length = app.hostTake();
      return length === IS_NUMBER ? app.hostTake() : text(length);
    });
    if (succeeded !== 1) throw new Error(answer.join(": "));
    return answer[1];
  };
}

export async function measureBuild(build, index, read) {
  const files = new Map();
  for (const { file } of index.builds[build].files) files.set(file, await read(file));
  return timesOf(() => startBuild(build, index, (file) => files.get(file)), "sum");
}

/**
 * `start` starts a program that is in memory, and `sum` names its function to measure. Cold: from there to the first
 * sum, in milliseconds. Warm: one sum once the engine has optimized it, in microseconds. Needs a fresh process or worker,
 * or cold is not cold.
 */
export async function timesOf(start, sum) {
  const loaded = performance.now();
  const call = await start();
  call(sum, 1);
  const cold = performance.now() - loaded;

  const time = (rounds) => {
    const started = performance.now();
    call(sum, rounds);
    return performance.now() - started;
  };
  let rounds = 1;
  while (time(rounds) < 40) rounds *= 2;
  const warm = Math.min(...Array.from({ length: 5 }, () => time(rounds)));
  return { cold, warm: (warm * 1000) / rounds };
}
