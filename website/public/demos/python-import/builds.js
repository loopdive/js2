// Starts one of the builds of the program. scripts/python-import/build.mts makes them and lists them in index.json.

/** `read` gives the bytes of a file of the folder `builds`. The answer: the program's functions. */
export async function startBuild(build, index, read) {
  if (build === "javascript") return import("./builds/main.js");
  const { instance } = await WebAssembly.instantiate(await read(index.builds[build].files[0].file));
  return instance.exports;
}

/** What a WebAssembly build has printed. */
export const printed = (program) =>
  Array.from({ length: program.__stdout_prepare() }, (_, i) => String.fromCharCode(program.__stdout_char(i))).join("");

/**
 * Cold: from the program in memory to its first result, in milliseconds. Warm: one round over 1,000 readings once the
 * engine has optimized it, in microseconds. `start` answers a function that calculates as many rounds as it is told.
 * Needs a fresh process or worker, or cold is not cold.
 */
export async function measureStart(start) {
  const started = performance.now();
  const measure = await start();
  measure(1);
  const cold = performance.now() - started;

  const time = (rounds) => {
    const before = performance.now();
    measure(rounds);
    return performance.now() - before;
  };
  let rounds = 1;
  while (time(rounds) < 40) rounds *= 2;
  const warm = Math.min(...Array.from({ length: 5 }, () => time(rounds)));
  return { cold, warm: (warm * 1000) / rounds };
}

export async function measureBuild(build, index, read) {
  const files = new Map();
  for (const { file } of index.builds[build].files) files.set(file, await read(file));
  return measureStart(async () => (await startBuild(build, index, (file) => files.get(file))).measure);
}
