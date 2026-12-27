import { describe, expect, it, vi } from "vitest";

describe("compiler catch path error locations", () => {
  it("reports an error of the binary emitter as a diagnostic", async () => {
    vi.doMock("../src/emit/binary.js", async () => {
      const actual = await vi.importActual<typeof import("../src/emit/binary.js")>("../src/emit/binary.js");
      return {
        ...actual,
        emitBinary: vi.fn(() => {
          throw new Error("mock binary emit fail");
        }),
      };
    });

    const { compile } = await import("../src/index.js");
    const result = await compile(`

export function demo(): number {
  return 1;
}
`);

    const err = result.errors.find((entry) => entry.message.includes("mock binary emit fail"));
    expect(err).toBeDefined();
    expect(result.success).toBe(false);
  });
});
