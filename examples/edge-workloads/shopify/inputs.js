// The inputs that the benchmark and the test hand to the functions: what their input queries ask Shopify for.
const line = (index) => ({
  id: `gid://shopify/CartLine/${index}`,
  quantity: 1 + ((index * 5) % 12),
  cost: { subtotalAmount: { amount: `${10 + (index % 7)}.50` } },
  merchandise: {
    __typename: "ProductVariant",
    id: `gid://shopify/ProductVariant/${1000 + index}`,
    product: {
      id: `gid://shopify/Product/${index % 25}`,
      title: `Product “${index % 25}”`,
      isGiftCard: index % 11 === 10,
      isBulky: index % 13 === 12,
    },
  },
});

/** A cart of `count` lines. */
export const cart = (count) => ({
  cart: {
    lines: Array.from({ length: count }, (_, index) => line(index)),
    deliveryGroups: [{ deliveryAddress: { address1: "P.O. Box 12" } }, { deliveryAddress: null }],
  },
  discount: { discountClasses: ["PRODUCT", "ORDER"] },
});
