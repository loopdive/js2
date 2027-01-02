// The line below every speed chart: when its figures were measured, at which commit of js2, with which versions, on which
// machine, and the command that repeats the run (#11024). It comes from the result files; what a file does not say is left
// out.
import { element } from "./benchmark-bar.js";
import { loadResults } from "./benchmark-speed-data.js";

const nodeTool = ({ node, v8 }) => node && `Node.js ${node.replace(/^v/, "")}${v8 ? ` (V8 ${v8.split("-")[0]})` : ""}`;
const machineOf = ({ cpu, cpus }) => cpu && `${cpu}, ${cpus} cores`;

/** What `environment` in a results file says (scripts/lib/measurement-environment.mjs). */
const ranOn = (environment = {}) => ({ tools: [nodeTool(environment)], machine: machineOf(environment) });

/** One run of several benchmarks: the manifest describes it for all of their files. */
const inManifest = (command, { inWasmtime = false } = {}) => ({
  file: "benchmark-manifest.json",
  command,
  runs({ generatedAt, sourceSha, toolVersions, environment = toolVersions }) {
    const { tools, machine } = ranOn(environment);
    const wasmtime = inWasmtime && `Wasmtime ${/\d[\d.]*/.exec(toolVersions.wasmtime)[0]}`;
    return [{ measuredAt: generatedAt, commit: sourceSha, tools: [...tools, wasmtime], machine }];
  },
});

/** Each package is measured in a run of its own. */
const packageRuns = (packages) =>
  packages.map(({ measuredAt, environment }) => ({ measuredAt, ...ranOn(environment) }));

const NPM_COMMAND = "pnpm run generate:npm-compat";
const SMALL = inManifest("pnpm run refresh:benchmarks");

/**
 * How the figures of each section were made: the command, the file that describes its runs, and how that becomes runs
 * `{ measuredAt, commit, tools, machine }`.
 */
export const SETUPS = {
  acorn: inManifest("pnpm run refresh:benchmarks:acorn", { inWasmtime: true }),
  octane: {
    file: "octane.json",
    command: "pnpm run refresh:benchmarks:octane",
    runs: ({ generatedAt, js2Commit, node, environment = { node } }) => [
      { measuredAt: generatedAt, commit: js2Commit, ...ranOn(environment) },
    ],
  },
  npm: { file: "npm-compat-perf.json", command: NPM_COMMAND, runs: packageRuns },
  small: SMALL,
  "small-programs": SMALL,
  kernels: SMALL,
  wasmtime: inManifest("pnpm run refresh:benchmarks:wasmtime", { inWasmtime: true }),
  eval: {
    file: "runtime-eval.json",
    command: "pnpm run refresh:benchmarks:eval",
    runs: ({ generatedAt, environment }) => [{ measuredAt: generatedAt, ...ranOn(environment) }],
  },
  python: {
    file: "python.json",
    command: "npx tsx scripts/python-benchmarks/build.mts",
    runs: ({ date, engine, processor }) => [{ measuredAt: date, tools: [engine], machine: processor }],
  },
};

const day = (time) =>
  new Date(time).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** The different values, without the unknown ones. */
const known = (values) => [...new Set(values.filter(Boolean))];

/** When, with what and where `runs` measured, as parts of a sentence. */
export function setupParts(runs) {
  const times = known(runs.map(({ measuredAt }) => measuredAt)).sort();
  const days = known([times.at(0), times.at(-1)]).map(day);
  const measured = days.length > 0 && `Measured ${known(days).join(" to ")}`;
  return known([
    measured,
    known(runs.flatMap(({ tools }) => tools)).join(", "),
    known(runs.map(({ machine }) => machine)).join(" or "),
  ]);
}

const commitLink = (commit) => {
  const link = element("a", "", `js2 ${commit.slice(0, 9)}`);
  link.href = `https://github.com/loopdive/js2/tree/${commit}`;
  return link;
};

const line = (runs, command) => {
  const commits = known(runs.map(({ commit }) => commit)).map(commitLink);
  const parts = [...setupParts(runs), ...commits].flatMap((part) => [part, " · "]);
  return element("p", "setup", ...parts, "Repeat it with ", element("code", "", command));
};

export const SETUP_STYLE = `
  .setup { margin: 18px 0 0; color: var(--fg-faint); font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
  .setup code { font-family: var(--mono, monospace); color: var(--fg-soft); }
  .setup a { color: inherit; text-decoration: underline; text-underline-offset: 3px; }
  .setup a::after { content: none; }
`;

/** The setup of those npm `programs` that have a speed. */
export const npmSetup = (programs) =>
  line(packageRuns(programs.filter(({ lanes }) => lanes.some(({ warm }) => warm)).map(({ pkg }) => pkg)), NPM_COMMAND);

/** The setup of a section whose result files are in `folder`, or nothing for one that describes itself. */
export async function benchmarkSetup(section, folder) {
  const setup = SETUPS[section];
  const results = setup && (await loadResults(folder + setup.file).catch(() => null));
  return results ? [line(setup.runs(results), setup.command)] : [];
}
