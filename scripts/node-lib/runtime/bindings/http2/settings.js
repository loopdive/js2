// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// The settings of a connection and the options of a session, in the arrays where Node's file leaves them and looks.
const { constants } = requireBuiltin.library.internalBinding("http2/constants");
/** In the order of the array; its place is also the number of its bit. */
const NAMES = [
  "HEADER_TABLE_SIZE",
  "ENABLE_PUSH",
  "INITIAL_WINDOW_SIZE",
  "MAX_FRAME_SIZE",
  "MAX_CONCURRENT_STREAMS",
  "MAX_HEADER_LIST_SIZE",
  "ENABLE_CONNECT_PROTOCOL",
];
const FLAGS = NAMES.length;
const MORE_COUNT = FLAGS + 1;
const MORE = MORE_COUNT + 1;
const MOST_MORE = 10;
const settingsBuffer = new Uint32Array(MORE + 2 * MOST_MORE);

/** What the program has set there: pairs of a setting's number and its value, those of HTTP/2 by their numbers. */
function takeSettings() {
  const settings = [];
  NAMES.forEach((name, index) => {
    if (settingsBuffer[FLAGS] & (1 << index))
      settings.push([constants[`NGHTTP2_SETTINGS_${name}`], settingsBuffer[index]]);
  });
  settings.sort(([one], [other]) => one - other);
  for (let at = MORE; at < MORE + 2 * settingsBuffer[MORE_COUNT]; at += 2)
    settings.push([settingsBuffer[at], settingsBuffer[at + 1]]);
  return settings;
}
/** Shows `settings`, by their numbers, and those that HTTP/2 does not know, a map. */
function showSettings(settings, others) {
  NAMES.forEach((name, index) => (settingsBuffer[index] = settings[constants[`NGHTTP2_SETTINGS_${name}`]]));
  settingsBuffer[MORE_COUNT] = others.size;
  settingsBuffer.set([...others].flat(), MORE);
}
function refreshDefaultSettings() {
  NAMES.forEach((name, index) => (settingsBuffer[index] = constants[`DEFAULT_SETTINGS_${name}`]));
  settingsBuffer[FLAGS] = (1 << NAMES.length) - 1;
  settingsBuffer[MORE_COUNT] = 0;
}

/** Of the further settings of the other end, those that the program wants to hear of. */
const wantedSettings = () =>
  Array.from({ length: settingsBuffer[MORE_COUNT] }, (_, index) => settingsBuffer[MORE + 2 * index] & 0xffff);

const OPTIONS = [
  "largestTable",
  "mostPromised",
  "mostHeaderBytes",
  "mostStreams",
  "padding",
  "mostHeaders",
  "mostPings",
  "mostUnconfirmed",
  "megabytes",
  "mostSettings",
  "resetsPerSecond",
  "resets",
  "allowsEdgeSpace",
];
const optionsBuffer = new Uint32Array(OPTIONS.length + 1);
/** The options that the program has set; no member for the others. */
function takeOptions() {
  const options = {};
  OPTIONS.forEach((name, index) => {
    if (optionsBuffer[OPTIONS.length] & (1 << index)) options[name] = optionsBuffer[index];
  });
  return options;
}

module.exports = {
  settingsBuffer,
  optionsBuffer,
  takeSettings,
  showSettings,
  refreshDefaultSettings,
  wantedSettings,
  takeOptions,
  /** Node counts `ENABLE_CONNECT_PROTOCOL`, which has the number 8, among these too. */
  isFurther: (setting) => setting >= FLAGS,
  MOST_FURTHER: MOST_MORE,
};
