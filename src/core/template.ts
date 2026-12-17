// src/core/template.ts
// Variable-only, handlebars-inspired templating for raw ZPL with context-aware escaping.

import type { DPI, Token } from '../_types.js';
import { Units } from '../_types.js';
import { emit } from './emit.js';
import { escapeField } from './field-escape.js';
import { Label } from './label.js';
import { tokenizeZPL } from './parse.js';
import type {
  ZPLCommandConstraint,
  ZPLDiagnostic,
  ZPLDiagnosticSpan,
  ZPLValidationPolicy,
  ZPLValidationResult,
} from './validation.js';
import { analyzeZPLTemplate, checkCommandConstraint, validateZPLTemplate } from './validation.js';

/** Options for {@link ZPLTemplate.compile}. */
export interface TemplateOptions {
  /** DPI passed to {@link Label.parse} by `toLabel` (default 203). Does not affect rendering. */
  dpi?: DPI;
  /** Units passed to {@link Label.parse} by `toLabel` (default dots). Does not affect rendering. */
  units?: Units;
  /** Throw when a placeholder has no value (default `true`). When `false`, missing values render as empty. */
  strict?: boolean;
}

/**
 * Saveable template document produced by `Label.toJSON()` and loaded by
 * {@link ZPLTemplate.fromJSON}.
 */
export interface LabelTemplateJSON {
  /** Format version; currently always 1. */
  version: 1;
  dpi: DPI;
  units: Units;
  /** Print width (^PW) in `units`, when the label sets one. */
  width?: number;
  /** Label length (^LL) in `units`, when the label sets one. */
  height?: number;
  /** Variables in order of first appearance. `sample` is for previews only. */
  variables: Array<{ name: string; sample?: string }>;
  /** ZPL with `{{name}}` placeholders. */
  zpl: string;
}

/** Data object supplied to {@link ZPLTemplate.render}. */
export type TemplateData = Readonly<Record<string, unknown>>;

/** A value a placeholder can be rendered from. */
export type TemplateValue = string | number | boolean | bigint;

/** Whitespace allowed around a placeholder name; must match `PLACEHOLDER_SPACE` below. */
type PlaceholderSpace = ' ' | '\t' | '\n' | '\r' | '\f' | '\v';

type TrimSpaces<S extends string> = S extends `${PlaceholderSpace}${infer R}`
  ? TrimSpaces<R>
  : S extends `${infer R}${PlaceholderSpace}`
    ? TrimSpaces<R>
    : S;

/** `{{{raw}}}` is matched as `{{` + `{raw` + `}}`, so drop the extra brace. */
type CleanName<P extends string> = TrimSpaces<P extends `{${infer R}` ? R : P>;

/**
 * Placeholder names in a template string literal, as a union.
 *
 * @example
 * ```typescript
 * type N = TemplateFields<'^FD{{customerName}}^FS^FD{{{raw}}}^FS'>; // 'customerName' | 'raw'
 * ```
 */
export type TemplateFields<
  S extends string,
  Acc extends string = never,
> = S extends `${string}{{${infer P}}}${infer Rest}`
  ? TemplateFields<Rest, Acc | CleanName<P>>
  : Acc;

/** Render data for a union of variable names; `never` gives the untyped {@link TemplateData}. */
export type DataForFields<F extends string> = [F] extends [never]
  ? TemplateData
  : { [K in F]: TemplateValue };

/**
 * Render data required by a template string. A non-literal `string` gives the untyped
 * {@link TemplateData}.
 */
export type TemplateDataFor<S extends string> = string extends S
  ? TemplateData
  : DataForFields<TemplateFields<S>>;

/** Result of {@link ZPLTemplate.check}. */
export interface TemplateCheck {
  /** True when `render` would succeed with this data. */
  ok: boolean;
  /** Names with no value (always empty when `strict` is false). */
  missing: string[];
  /** Names whose value cannot be rendered, with the reason. */
  invalid: Array<{ name: string; reason: string }>;
}

/** Non-throwing result returned by {@link ZPLTemplate.tryCompile}. */
export type ZPLTryCompileResult<TData = TemplateData> =
  | {
      ok: true;
      template: ZPLTemplate<TData>;
      diagnostics: readonly ZPLDiagnostic[];
    }
  | {
      ok: false;
      diagnostics: readonly ZPLDiagnostic[];
    };

/** Error thrown by {@link ZPLTemplate.compile}; diagnostics are also available structurally. */
export class ZPLCompileError extends Error {
  readonly diagnostics: readonly ZPLDiagnostic[];

  constructor(diagnostics: readonly ZPLDiagnostic[]) {
    super(diagnostics[0]?.message ?? 'ZPL template compilation failed.');
    this.name = 'ZPLCompileError';
    this.diagnostics = Object.freeze([...diagnostics]);
  }
}

// ---------------------------------------------------------------------------
// Internal compiled representation (shared with the `label` tagged template)
// ---------------------------------------------------------------------------

/** A placeholder slot. `raw` slots are inserted verbatim with no escaping or validation. */
export interface Slot {
  key: string;
  raw: boolean;
}

type Part = string | Slot;

/**
 * A compile failure tied to the placeholder slot that caused it, so callers can point at the
 * source. The message is the same one `compile()` has always thrown.
 */
export class TemplateCompileIssue extends Error {
  readonly code: string;
  readonly slot: Slot;
  readonly command: string | undefined;

  constructor(message: string, code: string, slot: Slot, command?: string) {
    super(message);
    this.name = 'TemplateCompileIssue';
    this.code = code;
    this.slot = slot;
    this.command = command;
  }
}

/**
 * A compiled piece of output.
 * - `cmd`: command params or text between commands; escaped slots must be numeric.
 * - `field`: `^FD`/`^FV` data; escaped slots are hex-escaped via `^FH`.
 *   `fh` is the field's existing `^FH` indicator, or `null` when the field has none.
 */
export type Piece =
  | { k: 'cmd'; head: string; parts: Part[] }
  | { k: 'field'; head: string; parts: Part[]; fh: string | null };

const DIGITS = /^\d+$/;

/**
 * True for `-?digits`, `-?digits.digits` or `-?.digits`. Implemented without a single combined
 * regex so it cannot backtrack polynomially on long digit runs from untrusted data.
 */
const isNumeric = (s: string): boolean => {
  const [int, frac, ...rest] = (s.startsWith('-') ? s.slice(1) : s).split('.');
  if (rest.length > 0) return false;
  if (frac === undefined) return DIGITS.test(int);
  return (int === '' || DIGITS.test(int)) && DIGITS.test(frac);
};

/**
 * Pick a private-use character that does not occur in `text`, to delimit slot markers. Because the
 * character is absent from the source, literal text can never be mistaken for a slot.
 */
export const pickSentinel = (text: string): string => {
  for (let code = 0xe000; code <= 0xf8ff; code++) {
    const c = String.fromCharCode(code);
    if (!text.includes(c)) return c;
  }
  throw new Error('Template contains every private-use character; cannot mark placeholders.');
};

/** Mark slot `i` as `c` + index + `c`; the tokenizer treats it as plain text. */
export const sentinel = (c: string, i: number): string => `${c}${i}${c}`;

/** Split on the sentinel character: odd segments are slot indexes, even ones literal text. */
const splitParts = (text: string, slots: Slot[], c: string): Part[] =>
  text
    .split(c)
    .map((s, i): Part => (i % 2 === 1 ? slots[Number(s)] : s))
    .filter((p) => p !== '');

/** Find the `^FH` indicator for the field containing tokens[idx], or null when the field has none. */
const findFieldHex = (tokens: Token[], idx: number): string | null => {
  for (let j = idx - 1; j >= 0; j--) {
    const t = tokens[j];
    if (t.k === 'FS') return null;
    if (t.k === 'Cmd' && t.mark === '^') {
      if (t.name === 'FS' || t.name === 'XA') return null;
      // Printers ignore CR/LF in the command stream, but a space is a valid indicator.
      if (t.name === 'FH') return t.params.replace(/[\r\n]/g, '')[0] ?? '_';
    }
  }
  return null;
};

/**
 * Escaping assumes the default `^` and `~` prefixes. `^CC`/`~CC` and `^CT`/`~CT` change them, so
 * a value could carry a live command (e.g. `!JA` after `^CT!`); reject them when values are escaped.
 *
 * Scans the source rather than tokens: printers ignore CR/LF even inside a command name
 * (`^C\nT` is `^CT`), and start a command at every `^` or `~`, even inside `^FD` data.
 */
const assertDefaultPrefixes = (src: string): void => {
  const found = src.replace(/[\r\n]/g, '').match(/[\^~][Cc][CcTt]/);
  if (found) {
    // ZPLTemplate reports this from validation, with a source span; Label rendering throws here.
    throw new Error(
      `${found[0]} changes a ZPL prefix character, so placeholder values cannot be escaped safely. Remove it, or use only {{{raw}}} placeholders.`,
    );
  }
};

/**
 * Compile a ZPL string whose placeholders were replaced by {@link sentinel} markers built from
 * the sentinel character `c` (see {@link pickSentinel}).
 *
 * @param loose - Back-compat mode for the `label` tag: slots outside fields, and inside fields that
 *   already declare `^FH`, are treated as raw.
 */
export function compilePieces(src: string, slots: Slot[], c: string, loose = false): Piece[] {
  const tokens = tokenizeZPL(src);
  if (!loose && slots.some((s) => !s.raw)) assertDefaultPrefixes(src);
  return tokens.map((t, idx): Piece => {
    const isField = t.k === 'FD' || (t.k === 'Cmd' && t.mark === '^' && t.name === 'FV');
    if (isField) {
      const fh = findFieldHex(tokens, idx);
      const data = t.k === 'FD' ? t.data : (t as Extract<Token, { k: 'Cmd' }>).params;
      const parts = splitParts(data, slots, c);
      return {
        k: 'field',
        head: t.k === 'FD' ? '^FD' : '^FV',
        parts: loose && fh !== null ? parts.map(asRaw) : parts,
        fh,
      };
    }

    let head: string;
    let body: string;
    if (t.k === 'Cmd') {
      head = `${t.mark}${t.name}`;
      body = t.params;
    } else {
      head = '';
      body = emit([t]);
    }
    const parts = splitParts(body, slots, c).map((p) => (loose ? asRaw(p) : p));
    // The ^FH indicator is needed at compile time to escape field values, so it must be literal.
    const fhSlot = t.k === 'Cmd' && head === '^FH' && parts.find((p) => typeof p !== 'string');
    if (!loose && fhSlot) {
      throw new TemplateCompileIssue(
        'Placeholders are not supported in ^FH parameters.',
        'ZPL_VARIABLE_CONTEXT',
        fhSlot,
        '^FH',
      );
    }
    if (t.k !== 'Cmd') {
      const bad = parts.find((p): p is Slot => typeof p !== 'string' && !p.raw);
      if (bad) {
        throw new TemplateCompileIssue(
          `Placeholder {{${bad.key}}} is outside a ZPL field or command; use {{{${bad.key}}}} to insert raw ZPL.`,
          'ZPL_VARIABLE_CONTEXT',
          bad,
        );
      }
    }
    return { k: 'cmd', head, parts };
  });
}

const asRaw = (p: Part): Part => (typeof p === 'string' ? p : { key: p.key, raw: true });

const partKind = (p: Part): 'literal' | 'raw' | 'escaped' =>
  typeof p === 'string' ? 'literal' : p.raw ? 'raw' : 'escaped';

/** Why a value cannot be rendered when the policy rejects the bare ^FH that escaping adds. */
const FIELD_HEX_REASON =
  'contains ^ or ~, which needs an added ^FH, but the validation policy does not allow a bare ^FH';

/**
 * Render compiled pieces. `lookup` returns the string for a slot, or `undefined` to render empty
 * (used for missing values in non-strict mode). With `allowFieldHex` false, a value that needs an
 * added `^FH` throws instead.
 */
export function renderPieces(
  pieces: Piece[],
  lookup: (slot: Slot) => string | undefined,
  allowFieldHex = true,
): string {
  let out = '';
  for (const piece of pieces) {
    const values = piece.parts.map((p) => (typeof p === 'string' ? p : (lookup(p) ?? '')));

    if (piece.k === 'cmd') {
      piece.parts.forEach((p, i) => {
        if (typeof p !== 'string' && !p.raw && values[i] !== '' && !isNumeric(values[i])) {
          throw new Error(
            `Placeholder {{${p.key}}} in ${piece.head} parameters must be numeric; got "${values[i]}". Use {{{${p.key}}}} to insert it unchecked.`,
          );
        }
      });
      out += piece.head + values.join('');
      continue;
    }

    const { texts, addsFieldHex } = escapeField(
      piece.parts.map((p, i) => ({ text: values[i], kind: partKind(p) })),
      piece.fh,
    );
    if (addsFieldHex && !allowFieldHex) {
      const index = piece.parts.findIndex(
        (p, i) => partKind(p) === 'escaped' && /[\^~]/.test(values[i]),
      );
      throw new Error(`Value for {{${(piece.parts[index] as Slot).key}}} ${FIELD_HEX_REASON}.`);
    }
    // ^FH makes escaped values print literally.
    out += (addsFieldHex ? '^FH' : '') + piece.head + texts.join('');
  }
  return out;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

// Whitespace class must match the `PlaceholderSpace` type above.
const PLACEHOLDER =
  /\{\{\{[ \t\n\r\f\v]*([\w$]+)[ \t\n\r\f\v]*\}\}\}|\{\{[ \t\n\r\f\v]*([\w$]+)[ \t\n\r\f\v]*\}\}/g;

/**
 * Turn a compile failure into a diagnostic. `slotSpans[i]` is the source span of `slots[i]`.
 * Anything other than a {@link TemplateCompileIssue} is unexpected and spans the whole source.
 */
const diagnosticFromCompileError = (
  source: string,
  error: unknown,
  slots: readonly Slot[],
  slotSpans: readonly ZPLDiagnosticSpan[],
): ZPLDiagnostic => {
  // Compilation only throws Error instances.
  const { message } = error as Error;
  if (!(error instanceof TemplateCompileIssue)) {
    return {
      code: 'ZPL_COMPILE_ERROR',
      severity: 'error',
      message,
      span: { start: 0, end: source.length },
    };
  }
  return {
    code: error.code,
    severity: 'error',
    message,
    span: slotSpans[slots.indexOf(error.slot)],
    command: error.command,
    variable: error.slot.key,
  };
};

/** Look up a variable using own properties only (no prototype keys like `constructor`). */
export const getValue = (data: unknown, name: string): unknown =>
  data !== null && typeof data === 'object' && Object.prototype.hasOwnProperty.call(data, name)
    ? (data as Record<string, unknown>)[name]
    : undefined;

/** Text for a variable whose value is known to be renderable; missing values render empty. */
const slotText = (values: ReadonlyMap<string, unknown>, key: string): string => {
  const value = values.get(key);
  return value === undefined || value === null ? '' : stringifyValue(key, value);
};

/** Convert a render value to text; only primitives are allowed. */
export const stringifyValue = (key: string, value: unknown): string => {
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  ) {
    return String(value);
  }
  throw new TypeError(
    `Value for {{${key}}} must be a string, number, boolean, or bigint; got ${typeof value}`,
  );
};

/**
 * A compiled ZPL template with handlebars-style variables.
 *
 * @remarks
 * - `{{name}}` inserts an escaped value from `data[name]`:
 *   - inside `^FD`/`^FV` field data, `^`, `~` and the hex indicator are hex-escaped and `^FH` is
 *     added when needed, so values always print literally;
 *   - inside command parameters (e.g. `^FO{{x}},{{y}}`), the value must be numeric;
 *   - anywhere else it is a compile error.
 * - `{{{name}}}` inserts the value raw, with no escaping or validation.
 *
 * Numbers are inserted as-is (no unit conversion). Literal template text is never modified,
 * except that `_` in a field becomes `_5F` when `^FH` has to be added to that field.
 *
 * @example
 * ```typescript
 * const tpl = ZPLTemplate.compile('^XA^FO{{x}},50^A0N,30,30^FD{{customerName}}^FS^XZ');
 * tpl.fields; // ['x', 'customerName']
 * tpl.render({ x: 40, customerName: 'ACME ^ Co' });
 * // ^XA^FO40,50^A0N,30,30^FH^FDACME _5E Co^FS^XZ
 * ```
 */
export class ZPLTemplate<TData = TemplateData> {
  /** Unique placeholder names in order of first appearance. */
  readonly fields: readonly string[];
  private readonly pieces: Piece[];
  private readonly opts: Required<TemplateOptions>;
  private readonly source: string;
  /** Policy checks that depend on placeholder values. */
  private readonly checks: {
    constraints: readonly ZPLCommandConstraint[];
    fieldHexAllowed: boolean;
  };

  private constructor(
    source: string,
    pieces: Piece[],
    fields: string[],
    opts: Required<TemplateOptions>,
    checks: ZPLTemplate['checks'],
  ) {
    this.source = source;
    this.pieces = pieces;
    this.checks = checks;
    this.fields = Object.freeze(fields);
    this.opts = opts;
    Object.freeze(this);
  }

  /**
   * Parse a template once; the result can be rendered many times. Throws on malformed or
   * misplaced placeholders. Names are flat (`[A-Za-z0-9_$]`); `{{a.b}}` is malformed.
   *
   * @remarks
   * For a string literal (or `as const`), the render data type is inferred from its
   * placeholders; see {@link TemplateDataFor}. With `strict: false`, every field is optional.
   */
  static compile<S extends string>(
    source: S,
    options: TemplateOptions & { strict: false },
  ): ZPLTemplate<Partial<TemplateDataFor<S>>>;
  static compile<S extends string>(
    source: S,
    options?: TemplateOptions,
  ): ZPLTemplate<TemplateDataFor<S>>;
  static compile<S extends string>(
    source: S,
    options: TemplateOptions = {},
  ): ZPLTemplate<TemplateDataFor<S>> {
    const result = ZPLTemplate.tryCompile(source, undefined, options);
    if (!result.ok) throw new ZPLCompileError(result.diagnostics);
    return result.template;
  }

  /**
   * Compile untrusted input without throwing for expected template or validation failures.
   * When supplied, `policy` is applied before a template instance is created.
   *
   * @remarks
   * With `commands.validateArguments`, a command that contains a placeholder cannot be fully
   * checked until its values are known. The returned template checks those commands, including
   * their `validate` callbacks, with the values substituted: `render()` throws and `check()`
   * reports the variables as invalid. Field values are checked as printed, after escaping, and a
   * value that needs an added `^FH` fails when the policy rejects a bare `^FH`.
   */
  static tryCompile<S extends string>(
    source: S,
    policy: ZPLValidationPolicy | undefined,
    options: TemplateOptions & { strict: false },
  ): ZPLTryCompileResult<Partial<TemplateDataFor<S>>>;
  static tryCompile<S extends string>(
    source: S,
    policy?: ZPLValidationPolicy,
    options?: TemplateOptions,
  ): ZPLTryCompileResult<TemplateDataFor<S>>;
  static tryCompile<S extends string>(
    source: S,
    policy?: ZPLValidationPolicy,
    options: TemplateOptions = {},
  ): ZPLTryCompileResult<TemplateDataFor<S>> {
    const analysis = analyzeZPLTemplate(source, policy);
    if (!analysis.ok) return { ok: false, diagnostics: analysis.diagnostics };

    // Validation has already rejected malformed placeholders, so every `{{` here is a slot.
    const slots: Slot[] = [];
    const slotSpans: ZPLDiagnosticSpan[] = [];
    try {
      const c = pickSentinel(source);
      const src = source.replace(
        PLACEHOLDER,
        (match: string, rawKey: string | undefined, key: string | undefined, offset: number) => {
          slots.push(rawKey ? { key: rawKey, raw: true } : { key: key as string, raw: false });
          slotSpans.push({ start: offset, end: offset + match.length });
          return sentinel(c, slots.length - 1);
        },
      );
      const pieces = compilePieces(src, slots, c);
      const fields = [...new Set(slots.map((s) => s.key))];
      const template = new ZPLTemplate<TemplateDataFor<S>>(
        source,
        pieces,
        fields,
        {
          dpi: options.dpi ?? (203 as DPI),
          units: options.units ?? Units.Dot,
          strict: options.strict ?? true,
        },
        { constraints: analysis.constraints, fieldHexAllowed: analysis.fieldHexAllowed },
      );
      return { ok: true, template, diagnostics: analysis.diagnostics };
    } catch (error) {
      return {
        ok: false,
        diagnostics: [
          ...analysis.diagnostics,
          diagnosticFromCompileError(source, error, slots, slotSpans),
        ],
      };
    }
  }

  /** Validate the original template source against a reusable consumer policy. */
  validate(policy: ZPLValidationPolicy): ZPLValidationResult {
    return validateZPLTemplate(this.source, policy);
  }

  /**
   * Compile a template document from `Label.toJSON()` (object or JSON string).
   * Uses the document's dpi/units; `options` can override them or set `strict`.
   */
  static fromJSON<TData = TemplateData>(
    json: LabelTemplateJSON | string,
    options: TemplateOptions = {},
  ): ZPLTemplate<TData> {
    const doc = (typeof json === 'string' ? JSON.parse(json) : json) as LabelTemplateJSON;
    if (doc.version !== 1) {
      throw new Error(`Unsupported template JSON version: ${String(doc.version)}`);
    }
    return ZPLTemplate.compile(doc.zpl, {
      dpi: doc.dpi,
      units: doc.units,
      ...options,
    }) as ZPLTemplate<TData>;
  }

  /**
   * Read every variable once, so rendering and policy checks see the same values even when `data`
   * has getters.
   */
  private snapshot(data: unknown): Map<string, unknown> {
    return new Map(this.fields.map((key) => [key, getValue(data, key)]));
  }

  /** Render the template to a ZPL string. */
  render(data: TData): string {
    const values = this.snapshot(data);
    const zpl = renderPieces(
      this.pieces,
      ({ key }) => {
        const value = values.get(key);
        if (value === undefined || value === null) {
          if (this.opts.strict) throw new Error(`Missing value for {{${key}}}`);
          return undefined;
        }
        return stringifyValue(key, value);
      },
      this.checks.fieldHexAllowed,
    );
    // renderPieces has rejected missing (strict) and non-primitive values, so lookups succeed.
    for (const constraint of this.checks.constraints) {
      const [failure] = checkCommandConstraint(constraint, (key) => slotText(values, key));
      if (failure) throw new Error(failure.message);
    }
    return zpl;
  }

  /**
   * Validate data without rendering. `ok` is true exactly when {@link render} would succeed.
   * Accepts any value, so it can screen untyped input (API payloads, form state).
   */
  check(data: unknown): TemplateCheck {
    const values = this.snapshot(data);
    const missing = new Set<string>();
    const invalid = new Map<string, string>();
    for (const piece of this.pieces) {
      for (const p of piece.parts) {
        if (typeof p === 'string') continue;
        const value = values.get(p.key);
        if (value === undefined || value === null) {
          if (this.opts.strict) missing.add(p.key);
          continue;
        }
        let text: string;
        try {
          text = stringifyValue(p.key, value);
        } catch {
          invalid.set(p.key, `must be a string, number, boolean, or bigint; got ${typeof value}`);
          continue;
        }
        if (piece.k === 'cmd' && !p.raw && text !== '' && !isNumeric(text)) {
          invalid.set(p.key, `must be numeric in ${piece.head} parameters; got "${text}"`);
        } else if (
          piece.k === 'field' &&
          piece.fh === null &&
          !p.raw &&
          !this.checks.fieldHexAllowed &&
          /[\^~]/.test(text)
        ) {
          invalid.set(p.key, FIELD_HEX_REASON);
        }
      }
    }
    for (const constraint of this.checks.constraints) {
      const keys = constraint.parts.flatMap((part) => (typeof part === 'string' ? [] : [part.key]));
      // Report each variable once: a missing or unrenderable value is the problem to fix first.
      if (keys.some((key) => missing.has(key) || invalid.has(key))) continue;
      for (const failure of checkCommandConstraint(constraint, (key) => slotText(values, key))) {
        for (const key of failure.keys) if (!invalid.has(key)) invalid.set(key, failure.message);
      }
    }
    return {
      ok: missing.size === 0 && invalid.size === 0,
      missing: [...missing],
      invalid: [...invalid].map(([name, reason]) => ({ name, reason })),
    };
  }

  /** Render the template and parse it into a fluent {@link Label}. */
  toLabel(data: TData): Label {
    return Label.parse(this.render(data), this.opts.dpi, this.opts.units);
  }
}
