// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// The pass rate of each Node.js module, from the counts of its test files.

/** Modules, each with the first words of the names of its test files that differ from its own name. */
const MODULES = {
  assert: "",
  async_hooks: "async als asyncresource",
  buffer: "blob",
  child_process: "child spawn",
  cluster: "",
  console: "",
  crypto: "x509 dsa",
  dgram: "",
  diagnostics_channel: "diagnostics",
  dns: "",
  domain: "",
  events: "event eventemitter",
  fs: "file filehandle fastutf8stream",
  http: "",
  http2: "h2 h2leak",
  https: "",
  inspector: "inspect",
  module: "esm cjs require import loaders",
  net: "tcp pipe socket socketaddress blocklist listen",
  os: "",
  path: "",
  perf_hooks: "perf performance performanceobserver",
  process: "next stdin stdout stdio signal cwd beforeexit promise promises unhandled uncaught",
  punycode: "",
  querystring: "",
  quic: "",
  readline: "",
  repl: "",
  sea: "",
  sqlite: "",
  stream: "stream2 stream3 streams readable duplex",
  string_decoder: "string",
  test: "runner mock",
  timers: "",
  tls: "tls13",
  trace_events: "trace",
  tty: "ttywrap",
  url: "",
  util: "sys mime",
  v8: "heapdump heapsnapshot",
  vm: "",
  wasi: "",
  worker_threads: "worker messageport messagechannel broadcastchannel",
  zlib: "",
  "Web APIs":
    "web webapi webstream webstorage websocket fetch eventsource eventtarget nodeeventtarget abortcontroller " +
    "abortsignal urlpattern structuredClone domexception messageevent navigator btoa",
};
const OTHER = "Command line and others";
const moduleOf = new Map(
  Object.entries(MODULES).flatMap(([name, words]) => [name, ...words.split(" ")].map((word) => [word, name])),
);

/** Rows `{ name, passed, total }`: the modules by name, then what belongs to none. */
function moduleRates(areas) {
  const rows = new Map([...Object.keys(MODULES), OTHER].map((name) => [name, { name, passed: 0, total: 0 }]));
  for (const [area, [passed, total]] of Object.entries(areas)) {
    const row = rows.get(moduleOf.get(area) ?? OTHER);
    row.passed += passed;
    row.total += total;
  }
  return [...rows.values()].filter((row) => row.total > 0);
}

const toneOf = ({ passed, total }) => (passed === total ? "pass" : passed ? "partial" : "fail");
const BADGES = { pass: "✓", partial: "⚠", fail: "✗" };

class NodeModuleRates extends HTMLElement {
  /** `{ "<first word of the test files' names>": [passed, total] }` */
  set areas(areas) {
    const root = this.shadowRoot ?? this.attachShadow({ mode: "open" });
    root.innerHTML = `
      <style>
        :host { display:block; margin-top:32px; font-variant-numeric:tabular-nums }
        summary { cursor:pointer; padding:18px 0; border:solid var(--line,#ffffff1f); border-width:1px 0; font-size:17px; font-weight:600; color:var(--fg,#fff) }
        ul { columns:2; column-gap:48px; margin:16px 0 0; padding:0; list-style:none }
        li { display:grid; grid-template-columns:24px minmax(0,1fr) auto 92px 44px; align-items:center; gap:10px; padding:9px 0; break-inside:avoid; border-bottom:1px solid var(--line,#ffffff1f) }
        .name { font-size:15px; color:var(--fg,#fff); overflow-wrap:anywhere }
        .count,.rate { font-family:var(--mono,monospace); font-size:11px; color:var(--fg-soft,#b5b9c3); text-align:right; white-space:nowrap }
        .track { height:7px; border-radius:999px; overflow:hidden; background:#ffffff1f }
        .fill { display:block; height:100%; background:#3fb950 }
        .badge { text-align:center }
        [data-tone=pass] .badge { color:#4ade80 }
        [data-tone=partial] .badge { color:#fbbf24 }
        [data-tone=fail] .badge { color:#f87171 }
        @media (max-width:900px) { ul { columns:1 } }
        @media (max-width:480px) { li { grid-template-columns:20px minmax(0,1fr) auto 56px 40px; gap:8px } }
      </style>
      <details open><summary>Pass rate of each Node.js module</summary><ul></ul></details>`;
    root.querySelector("ul").append(...moduleRates(areas).map((row) => this.row(row)));
  }

  row({ name, passed, total }) {
    const li = document.createElement("li");
    const tone = toneOf({ passed, total });
    const rate = ((100 * passed) / total).toFixed(0) + "%";
    li.dataset.tone = tone;
    li.title = `${name}: ${passed} passed, ${total - passed} failed`;
    li.innerHTML = `<span class="badge" aria-hidden="true">${BADGES[tone]}</span><span class="name">${name}</span>
      <span class="count">${passed} / ${total}</span>
      <span class="track" aria-hidden="true"><span class="fill" style="width:${(100 * passed) / total}%"></span></span>
      <span class="rate">${rate}</span>`;
    return li;
  }
}

customElements.define("node-module-rates", NodeModuleRates);
