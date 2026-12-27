export interface Item {
  name: string;
  /** In cents. */
  price: number;
  count: number;
}

export function lineTotal(item: Item): number {
  return item.price * item.count;
}
