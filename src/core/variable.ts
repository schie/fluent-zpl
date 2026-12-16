// src/core/variable.ts
// Template variables for the fluent API: self-contained markers that ride along inside strings.

/** Values accepted as a variable's sample. */
export type VariableSample = string | number;

const START = '\uE002';
const SAMPLE = '\uE003';
const END = '\uE004';

/**
 * Matches a candidate variable marker; group 1 is its body. Only bodies accepted by
 * {@link isMarkerBody} are variables; anything else is literal text.
 */
export const VARIABLE_MARKER = /\uE002([^\uE002\uE004]*)\uE004/g;

const NAME = /^[\w$]+$/;
const HEX = /^[0-9A-F]*$/;

/** True when a marker body is exactly what {@link variable} produces: a name and optional hex sample. */
export const isMarkerBody = (body: string): boolean => {
  const [name, hex, ...rest] = body.split(SAMPLE);
  return (
    rest.length === 0 &&
    NAME.test(name) &&
    (hex === undefined || (HEX.test(hex) && hex.length % 2 === 0))
  );
};

/** Split a marker body into its name and decoded sample (undefined when none was given). */
export const parseMarker = (body: string): { name: string; sample: string | undefined } => {
  const [name, hex] = body.split(SAMPLE);
  return { name, sample: hex === undefined ? undefined : fromHex(hex) };
};

const toHex = (s: string): string =>
  Array.from(new TextEncoder().encode(s), (b) =>
    b.toString(16).toUpperCase().padStart(2, '0'),
  ).join('');

/** Decode the hex sample captured by {@link VARIABLE_MARKER}. */
export const fromHex = (hex: string): string =>
  new TextDecoder().decode(Uint8Array.from(hex.match(/../g) ?? [], (h) => parseInt(h, 16)));

/** Validate a variable name: letters, digits, `_` and `$` only (no dots; data is flat). */
export const assertName = (name: string): void => {
  if (!NAME.test(name)) throw new Error(`Malformed variable name "${name}"`);
};

/**
 * True when the string contains at least one complete {@link variable} marker. Stray private-use
 * characters (e.g. a lone `\uE002`) are literal text, not variables.
 */
export const hasVariables = (s: string): boolean => {
  if (!s.includes(START)) return false;
  for (const m of s.matchAll(VARIABLE_MARKER)) {
    if (isMarkerBody(m[1])) return true;
  }
  return false;
};

/**
 * Mark a value as a template variable.
 *
 * @remarks
 * Pass the result wherever the fluent API takes field data, such as `text`, barcode `data`,
 * `qr` text, `addressBlock` lines, or GS1 AI values. It can be combined with literal text
 * (`` `Order ${variable('orderId')}` ``).
 *
 * - `label.toZPL()` prints the sample value; `label.toZPL(data)` uses `data` and falls back to
 *   the sample. A variable with neither throws.
 * - `label.toJSON()` exports a template document: ZPL with `{{name}}` placeholders plus the
 *   variable list and samples. Rendering a template never falls back to samples.
 *
 * Variables are only allowed in field data (`^FD`/`^FV`); using one in a comment or command
 * parameter throws when the label is output.
 *
 * @param name - Key in the (flat) render data, e.g. `customerName`.
 * @param sample - Value used by `toZPL()` when no data is supplied (previews, test prints).
 * @returns An opaque marker string. Do not inspect or modify it.
 *
 * @example
 * ```typescript
 * const lbl = Label.create({ w: 400, h: 300 })
 *   .text({ at: { x: 20, y: 20 }, text: variable('customerName', 'Jane Doe') });
 *
 * lbl.toZPL();                                // ...^FDJane Doe^FS...
 * lbl.toZPL({ customerName: 'Bob' });   // ...^FDBob^FS...
 * lbl.toJSON().zpl;                          // ...^FD{{customerName}}^FS...
 * ```
 */
export function variable(name: string, sample?: VariableSample): string {
  assertName(name);
  return sample === undefined
    ? `${START}${name}${END}`
    : `${START}${name}${SAMPLE}${toHex(String(sample))}${END}`;
}
