export const EXOTIC_TEXTS = [
  "",
  "a",
  "😀",
  "é😀\ud800\0",
  "0123456789",
  "ppé😀\ud800\0qq",
  "length",
  "own",
  "0",
  "1",
  "2",
  "3",
  "4",
  "5",
  "6",
  "7",
  "8",
  "9",
  "10",
  "2147483647",
  "2147483648",
  "4294967294",
  "4294967295",
  "9007199254740991",
  "99999999999",
  "00",
  "01",
  "-0",
  "-1",
  "1.0",
  "1e0",
  "NaN",
  "Infinity",
  " ",
  "１",
  "1\0",
];
export interface StringExoticRuntime {
  text(index: number): object;
  createRoot(): object;
  createWithPrototype(proto: object): object;
  make(proto: object, payload: object): object;
  payload(wrapper: object): object;
  boolean(proto: object): object;
  symbol(): object;
  arrayIndex(key: unknown): bigint;
  own(object: object, key: unknown): [number, unknown];
  inherited(object: object, key: unknown): [number, unknown];
  put(object: object, key: object, value: unknown, flags: number, sequence: number): void;
  count(object: object): number;
  codeUnit(string: unknown, index: number): number;
  length(string: unknown): number;
  rope(left: object, right: object): object;
  slice(): object;
}
