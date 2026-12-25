// program/readings.py in TypeScript, for the comparison on the page /demos/python-import/ (#9518).
export class Summary {
  constructor(
    readonly count: number,
    readonly low: number,
    readonly high: number,
    readonly mean: number,
    readonly deviation: number,
  ) {}

  spread(): number {
    return this.high - this.low;
  }
}

export function summarize(readings: number[]): Summary {
  if (readings.length === 0) throw new RangeError("no readings");
  let low = readings[0]!;
  let high = readings[0]!;
  let total = 0;
  for (const reading of readings) {
    total += reading;
    if (reading < low) low = reading;
    if (reading > high) high = reading;
  }
  const mean = total / readings.length;
  let squares = 0;
  for (const reading of readings) {
    const difference = reading - mean;
    squares += difference * difference;
  }
  return new Summary(readings.length, low, high, mean, Math.sqrt(squares / readings.length));
}

export function smooth(readings: number[], width = 3): number[] {
  const result: number[] = [];
  let total = 0;
  for (let i = 0; i < readings.length; i++) {
    total += readings[i]!;
    if (i >= width) total -= readings[i - width]!;
    result.push(total / Math.min(i + 1, width));
  }
  return result;
}
