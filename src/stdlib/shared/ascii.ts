// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8579 — digits and letters of ASCII. A character is a text of length 1; the empty text is in no class.
import { indexOf } from "./lists.js";

const UPPERCASE = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const LOWERCASE = "abcdefghijklmnopqrstuvwxyz";

export function isDigit(character: string): boolean {
  return character >= "0" && character <= "9";
}

export function isLowercaseLetter(character: string): boolean {
  return character >= "a" && character <= "z";
}

function isUppercaseLetter(character: string): boolean {
  return character >= "A" && character <= "Z";
}

export function isLetter(character: string): boolean {
  return isLowercaseLetter(character) || isUppercaseLetter(character);
}

/** ASCII-lowercase. */
export function toLowercase(text: string): string {
  let lowercase = "";
  for (let index = 0; index < text.length; index++) {
    const character = text[index]!;
    lowercase += isUppercaseLetter(character) ? LOWERCASE[indexOf(UPPERCASE, character)]! : character;
  }
  return lowercase;
}
