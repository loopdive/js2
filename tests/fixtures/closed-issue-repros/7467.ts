var a: Float64Array | undefined = new Float64Array(2);
var out = "" + a?.buffer.byteLength + (a as any).byteLength;
