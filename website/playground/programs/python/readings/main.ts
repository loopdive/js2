// Statistics written in Python, called from TypeScript.
// Both files become one WebAssembly module, and TypeScript knows Python's types.
import { smooth, summarize } from "./readings.py";

const readings = [21.5, 22.1, 19.8, 24, 23.2, 22.7, 18.9, 25.3];

export function main(): void {
  const summary = summarize(readings);
  console.log(`${summary.count} readings from ${summary.low} to ${summary.high}`);
  console.log(`Spread ${summary.spread().toFixed(1)}, mean ${summary.mean.toFixed(2)}`);
  console.log(`Standard deviation ${summary.deviation.toFixed(2)}`);

  const line = smooth(readings, 3);
  console.log(`Smoothed: ${line.map((value) => value.toFixed(1)).join(", ")}`);

  // Python's exceptions arrive as JavaScript errors.
  try {
    summarize([]);
  } catch (error) {
    console.log(String(error));
  }
}
