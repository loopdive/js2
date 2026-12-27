// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8843 — Intl.supportedValuesOf. A value is supported if a constructor of Intl can use it.
import { rangeError } from "../shared/intrinsics.js";
import { splitList } from "../shared/table.js";
import { CURRENCIES, TIME_ZONES } from "./supported-lists.js";

/** AvailableCalendars: the ones that src/stdlib/temporal/calendars computes, and iso8601. */
const CALENDARS =
  "buddhist,chinese,coptic,dangi,ethioaa,ethiopic,gregory,hebrew,indian,islamic-civil,islamic-tbla,islamic-umalqura,iso8601,japanese,persian,roc";

/** AvailableNumberingSystems: the ones with a digit for a digit (ECMA-402, table 4). */
const NUMBERING_SYSTEMS =
  "adlm,ahom,arab,arabext,bali,beng,bhks,brah,cakm,cham,deva,diak,fullwide,gara,gong,gonm,gujr,gukh,guru,hanidec,hmng,hmnp,java,kali,kawi,khmr,knda,krai,lana,lanatham,laoo,latn,lepc,limb,mathbold,mathdbl,mathmono,mathsanb,mathsans,mlym,modi,mong,mroo,mtei,mymr,mymrepka,mymrpao,mymrshan,mymrtlng,nagm,newa,nkoo,olck,onao,orya,osma,outlined,rohg,saur,segment,shrd,sind,sinh,sora,sund,sunu,takr,talu,tamldec,telu,thai,tibt,tirh,tnsa,tols,vaii,wara,wcho";

/** AvailableUnits: the simple units that the specification sanctions (table 2). */
const UNITS =
  "acre,bit,byte,celsius,centimeter,day,degree,fahrenheit,fluid-ounce,foot,gallon,gigabit,gigabyte,gram,hectare,hour,inch,kilobit,kilobyte,kilogram,kilometer,liter,megabit,megabyte,meter,microsecond,mile,mile-scandinavian,milliliter,millimeter,millisecond,minute,month,nanosecond,ounce,percent,petabyte,pound,second,stone,terabit,terabyte,week,yard,year";

/** The values of `key`, separated by commas. */
function supportedValues(key: string): string {
  if (key === "calendar") return CALENDARS;
  if (key === "collation") return "compat,eor,phonebk,pinyin,searchjl,stroke,trad";
  if (key === "currency") return CURRENCIES;
  if (key === "numberingSystem") return NUMBERING_SYSTEMS;
  if (key === "timeZone") return TIME_ZONES;
  if (key === "unit") return UNITS;
  throw rangeError(`${key} is not a kind of value`);
}

/** A method, because a built-in function is no constructor. */
export const { supportedValuesOf } = {
  supportedValuesOf(key: unknown): string[] {
    return splitList(supportedValues(`${key}`), ",");
  },
};
