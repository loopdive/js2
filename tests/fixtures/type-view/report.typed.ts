//| A type without a note is proven by the compiler alone.
// Proven, inferred, annotated and open types side by side.
export function area(width: number, height: number): number { //| area(): from TypeScript, the file shows it too
                                                      //| width: annotated, not proven
                                                      //| height: annotated, not proven
  const size: number = width * height;                //| size: from TypeScript, the file shows it too
  return size;
}

function pad(text: string, width: number): string {   //| pad(): known, but held as any
                                                      //| text: known, but held as any
                                                      //| width: known, but held as any
  let out: string = text;                             //| out: known, but held as any
  while (out.length < width) out = " " + out;
  return out;
}

function parse(value: string): number | string {      //| parse(): one of these, held as any
                                                      //| value: known, but held as any
  if (value === "-") return "none";
  return 0;
}

function limitOf(options: any, scale: number): number | string { //| limitOf(): one of these, held as any
                                                      //| options: any in the source, holds Record<string, any>
                                                      //| scale: known, but held as any
  const limit: number = options.limit;                //| limit: known, but held as any
  const id: string = scale + "#";                     //| id: known, but held as any
  return limit ? limit : id;
}

let total: number = 0;                                //| total: from TypeScript, the file shows it too
for (let i: number = 0; i < 3; i++) total += area(i, 2);
const cell: number | string = parse("-");             //| cell: one of these, held as any
const twice: Function = (n: number): number => n * 2; //| twice: known, but held as any
                                                      //| twice(): known, but held as any
                                                      //| n: known, but held as any
console.log(pad("a", 3), cell, twice(4), limitOf({ limit: 1 }, 2), total);
