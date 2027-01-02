// (#11082) The bar of a program's size: the program itself, extended by the engine that it needs to run. JavaScript needs V8,
// WebAssembly needs V8 or Wasmtime, and a native executable needs neither. The visitor can leave the engines out.
import { barWith, element, keyOf, tint } from "./benchmark-bar.js";
import { engineOf, ENGINES, inBytes, sumOf } from "./benchmark-speed-data.js";
import { figure, inWords, partKey, partStyle, scaleOf, stackedTrack } from "./benchmark-stacked-bar.js";

const PARTS = {
  code: { name: "program", tint: tint("20, 140, 120", "70, 205, 180", "111, 214, 195") },
  engine: { name: "engine", tint: tint("80, 92, 125", "125, 140, 180", "175, 188, 218") },
};

export const SIZE_STYLE = `
  .bar.sizes > .caption { display: block; }
  .bar.sizes > .caption.key { display: flex; }
  ${partStyle(PARTS)}
`;

export const hasSize = ({ bytes }) => bytes?.own > 0;

/** Which `engines` the sizes of `lanes` count, as a line for below their charts, or nothing. */
export function engineNote(lanes, engines) {
  const counted = Object.values(engines).map(({ tool, bytes }) => `${tool}, ${inBytes(bytes)}`);
  if (counted.length === 0 || !lanes.some(hasSize)) return [];
  return [element("p", "setup", `An engine counts with its whole executable: ${counted.join("; ")}.`)];
}

/** The chart of the sizes of `lanes`. `engines` are those to count (`loadEngines`). */
export function sizeChart(lanes, { baseline: baselineName = "V8", engines = {} }) {
  const sized = (bytes, engine) => {
    if (!(bytes > 0)) return null;
    return [["code", bytes], ...(engines[engine] ? [["engine", engines[engine].bytes]] : [])];
  };
  const barsOf = (lane) => [sized(lane.bytes?.own, engineOf(lane)), sized(lane.bytes?.baseline, "v8")];
  const words = (name, parts) => (parts ? inWords(name, parts, PARTS, inBytes) : `${name} not measured`);
  const lines = [{ name: baselineName, kind: "warm", at: sumOf }];
  return {
    title: "Size",
    heading: () =>
      partKey(
        PARTS,
        lanes.map((lane) => barsOf(lane)[0]),
        lines,
      ),
    barsOf(builds) {
      const end = scaleOf(builds.flatMap(barsOf));
      return (lane) => {
        const [own, baseline] = barsOf(lane);
        const figures = [[figure("code", own?.slice(0, 1), inBytes), own ? PARTS.code.name : ""]];
        figures.push(
          own?.length > 1
            ? [figure("total", own, inBytes), `with ${ENGINES[engineOf(lane)].label}`]
            : [element("span"), ""],
        );
        return barWith(
          "stacked sizes",
          `${words("Size", own)}; ${words(baselineName, baseline)}`,
          figures,
          stackedTrack(own, baseline, { end, lines }),
          baseline ? [keyOf("mark", "warm", `${baselineName} ${inBytes(sumOf(baseline))}`)] : [],
        );
      };
    },
  };
}
