// program/readings.py in TypeScript, for the comparison on the page /demos/python-import/ (#9518).
export class Summary {
  count;
  low;
  high;
  mean;
  deviation;
  constructor(count, low, high, mean, deviation) {
    this.count = count;
    this.low = low;
    this.high = high;
    this.mean = mean;
    this.deviation = deviation;
  }
  spread() {
    return this.high - this.low;
  }
}
export function summarize(readings) {
  if (readings.length === 0) throw new RangeError("no readings");
  let low = readings[0];
  let high = readings[0];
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
export function smooth(readings, width = 3) {
  const result = [];
  let total = 0;
  for (let i = 0; i < readings.length; i++) {
    total += readings[i];
    if (i >= width) total -= readings[i - width];
    result.push(total / Math.min(i + 1, width));
  }
  return result;
}
