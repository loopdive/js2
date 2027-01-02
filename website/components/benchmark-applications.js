import { PROBLEM_STYLE, problemNote } from "./benchmark-problem.js";
import { median } from "./benchmark-speed-data.js";

const programs = {
  acorn: ["Acorn", "Parse its own source"],
  "hono-routing": ["Hono", "Match routes and extract IDs"],
  json: ["JSON", "Parse, update and serialize"],
  "stable-json": ["Stable JSON", "Serialize with sorted keys"],
  zod: ["Zod", "Validate and normalize names"],
  "api-in-memory": ["JSON API", "Route, validate and respond"],
  "react-ssr": ["React SSR", "Render lists to HTML"],
};
const hosts = { node: "Node.js", standalone: "WasmGC", linear: "Linear" };
const states = {
  verified: "Matched",
  divergent: "Mismatch",
  timeout: "Timed out",
  unsupported: "Unsupported",
  failed: "Failed",
};

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function result(row, count, verify) {
  const cell = element("td", "");
  if (!row || !Object.hasOwn(states, row.status)) throw new Error("Missing result");
  if (row.status !== "verified") {
    const detail = { timeout: "15 min limit", divergent: "Input " + row.input }[row.status];
    cell.append(
      problemNote({
        problem: [states[row.status], detail].filter(Boolean).join(" · "),
        error: [row.phase, row.error].filter(Boolean).join(": "),
      }),
    );
    cell.className = "problem";
  } else if (verify) {
    cell.append(
      element("strong", row.target === "node" ? "Reference" : "Matched"),
      element("small", count.toLocaleString("en-US") + " checked"),
    );
  } else {
    if (
      row.runs?.length !== 5 ||
      row.runs.some((run) => run.samplesUs?.length !== 9 || !run.samplesUs.every((us) => Number.isFinite(us) && us > 0))
    )
      throw new Error("Missing timing");
    const times = row.runs.map((run) => median(run.samplesUs)).sort((a, b) => a - b);
    const scale = times[2] >= 1000 ? 1000 : 1;
    const value = (time) =>
      Number((time / scale).toPrecision(3)).toLocaleString("en-US", { maximumSignificantDigits: 3 });
    cell.append(
      element("strong", value(times[2]) + (scale === 1 ? " µs" : " ms")),
      element("small", "IQR " + value(times[1]) + "–" + value(times[3])),
    );
  }
  return cell;
}

export function renderApplications(data) {
  if (
    data.version !== 1 ||
    typeof data.verify !== "boolean" ||
    data.rows.length !== Object.keys(programs).length * Object.keys(hosts).length
  )
    throw new Error("Incomplete report");
  const table = element("table", "");
  const head = table.createTHead().insertRow();
  for (const label of ["Workload", ...Object.values(hosts)]) head.append(element("th", label));
  const body = table.createTBody();
  for (const [name, [label, detail]] of Object.entries(programs)) {
    const line = body.insertRow();
    const title = element("th", label);
    title.scope = "row";
    title.append(element("small", detail));
    line.append(title);
    const rows = data.rows.filter((row) => row.name === name);
    const reference = rows.find((row) => row.target === "node");
    for (const target of Object.keys(hosts)) {
      const row = rows.find((item) => item.target === target);
      if (
        row?.status === "verified" &&
        (row.passed !== data.inputs[name].count ||
          !row.digest ||
          reference?.status !== "verified" ||
          reference.digest !== row.digest)
      )
        throw new Error("Invalid output");
      line.append(result(row, data.inputs[name].count, data.verify));
    }
  }
  const note = element(
    "p",
    [
      data.verify
        ? "Output checks only"
        : "Warm time per operation, lower is better, median and interquartile range across five processes",
      "Node.js " + data.node,
      data.at.slice(0, 10) + " UTC",
    ].join(" · "),
  );
  const revision = element("a", data.sourceSha.slice(0, 10));
  revision.href = "https://github.com/loopdive/js2/tree/" + data.sourceSha + "/benchmarks/applications";
  note.append(" · ", revision);
  const wrap = element("div", "");
  wrap.append(element("style", PROBLEM_STYLE), table);
  wrap.tabIndex = 0;
  wrap.setAttribute("role", "region");
  wrap.setAttribute("aria-label", "Application results");
  return [note, wrap];
}

const container = globalThis.document?.getElementById("application-results");
if (container) {
  try {
    const response = await fetch("./results/applications.json");
    if (!response.ok) throw new Error("Missing report");
    container.replaceChildren(...renderApplications(await response.json()));
  } catch {
    container.textContent = "The full report could not be verified. See the raw results below.";
  }
}
