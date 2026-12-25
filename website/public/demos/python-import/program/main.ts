import { smooth, summarize } from "./readings.py";

const readings: number[] = [];

export function add(reading: number): void {
  readings.push(reading);
}

export function report(width: number): void {
  try {
    const summary = summarize(readings);
    console.log(
      `${summary.count} readings from ${summary.low} to ${summary.high}, spread ${summary.spread().toFixed(1)}`,
    );
    console.log(`Mean ${summary.mean.toFixed(2)}, standard deviation ${summary.deviation.toFixed(2)}`);
    const line = smooth(readings, width);
    console.log(`Smoothed: ${line.map((value) => value.toFixed(1)).join(", ")}`);
  } catch (error) {
    console.log(String(error));
  }
  readings.length = 0;
}

/** For the figures: `rounds` times what `report` calculates, for 1,000 readings. */
export function measure(rounds: number): number {
  const many = Array.from({ length: 1000 }, (_, i) => (i * 7919) % 997);
  let sum = 0;
  for (let round = 0; round < rounds; round++) sum += summarize(many).mean + smooth(many, 5)[999]!;
  return sum;
}
