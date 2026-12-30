// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Drawing on canvases made by this program. No pixel reads, external sources or native context handles. */
import type { Holder } from "./page-values.js";

export function drawing(canvas: HTMLCanvasElement, source: (view: Holder) => Node, expose: (view: Holder) => Holder) {
  let context: Holder | undefined;
  return {
    get width() {
      return canvas.width;
    },
    set width(value: number) {
      canvas.width = dimension(value);
    },
    get height() {
      return canvas.height;
    },
    set height(value: number) {
      canvas.height = dimension(value);
    },
    getContext(type: string) {
      if (type !== "2d") return null;
      if (context) return context;
      const pen = canvas.getContext("2d");
      if (!pen) return null;
      const view: Holder = {
        drawImage(image: Holder, ...args: number[]) {
          const other = source(image);
          if (other.nodeName !== "CANVAS") throw new TypeError("Expected a program canvas");
          Reflect.apply(pen.drawImage, pen, [other, ...numbers(args)]);
        },
        fillText(text: string, x: number, y: number) {
          if (typeof text !== "string") throw new TypeError("Expected text");
          numbers([x, y]);
          pen.fillText(text, x, y);
        },
      };
      for (const name of ["beginPath", "arc", "fill", "fillRect", "clearRect", "lineTo", "stroke"] as const)
        view[name] = (...args: number[]) => Reflect.apply(pen[name], pen, numbers(args));
      for (const name of ["fillStyle", "strokeStyle", "font", "globalCompositeOperation", "lineWidth"] as const)
        Object.defineProperty(view, name, {
          set(value: unknown) {
            if (typeof value !== "string" && typeof value !== "number") throw new TypeError("Expected a drawing value");
            Reflect.set(pen, name, value);
          },
        });
      return (context = expose(view));
    },
  };
}

function numbers(args: number[]) {
  if (!args.every(Number.isFinite)) throw new TypeError("Expected drawing coordinates");
  return args;
}

function dimension(value: number) {
  if (!Number.isInteger(value) || value < 0 || value > 4096) throw new RangeError("Invalid canvas size");
  return value;
}
