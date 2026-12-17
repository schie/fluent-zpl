// src/core/field-escape.ts
// Escaping of placeholder values in ^FD/^FV field data, shared by rendering and policy checks so
// both see exactly what the printer receives.

/** A piece of field data: literal template text, or a raw or escaped placeholder value. */
export interface FieldText {
  text: string;
  kind: 'literal' | 'raw' | 'escaped';
}

/** Hex-escape `^`, `~`, and the indicator character for use inside an `^FH` field. */
export const hexEscape = (s: string, indicator: string): string => {
  let out = '';
  for (const ch of s) {
    out +=
      ch === '^' || ch === '~' || ch === indicator
        ? indicator + ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')
        : ch;
  }
  return out;
};

/**
 * Field data as the printer receives it, one text per part. Escaped values are hex-escaped with
 * the field's `^FH` indicator `fh`. When the field has none and an escaped value contains `^` or
 * `~`, `^FH` must be added before the field (`addsFieldHex`) and literal underscores escaped too.
 */
export function escapeField(
  parts: readonly FieldText[],
  fh: string | null,
): { texts: string[]; addsFieldHex: boolean } {
  if (fh !== null) {
    return {
      texts: parts.map((p) => (p.kind === 'escaped' ? hexEscape(p.text, fh) : p.text)),
      addsFieldHex: false,
    };
  }
  const addsFieldHex = parts.some((p) => p.kind === 'escaped' && /[\^~]/.test(p.text));
  if (!addsFieldHex) return { texts: parts.map((p) => p.text), addsFieldHex };
  return {
    texts: parts.map((p) => {
      if (p.kind === 'literal') return p.text.split('_').join('_5F');
      return p.kind === 'raw' ? p.text : hexEscape(p.text, '_');
    }),
    addsFieldHex,
  };
}
