function red(state: number, a: any): any {
  return state === undefined ? "u" : state;
}
var fn: any = red;
var out = "" + fn(undefined, 1) + fn(3, 1);
const o: any = {
  r() {
    return undefined;
  },
};
out += o.r() === undefined;
