/** Structured, policy-driven validation for untrusted ZPL templates. */

import type { FieldText } from './field-escape.js';
import { escapeField } from './field-escape.js';

/** A zero-based, end-exclusive UTF-16 source range. */
export interface ZPLDiagnosticSpan {
  start: number;
  end: number;
}

/** A validation or compilation problem tied to the original template source. */
export interface ZPLDiagnostic {
  code: string;
  severity: 'error' | 'warning';
  message: string;
  span: ZPLDiagnosticSpan;
  command?: string;
  /** Zero-based command argument index. */
  argumentIndex?: number;
  variable?: string;
}

/** A parsed command exposed to policy callbacks and validation consumers. */
export interface ZPLParsedCommand {
  command: string;
  mark: '^' | '~';
  name: string;
  params: string;
  arguments: readonly string[];
  span: ZPLDiagnosticSpan;
  argumentSpans: readonly ZPLDiagnosticSpan[];
}

/**
 * Declarative validation for one command argument. Arguments are comma-delimited, except that
 * `^FD`, `^FV` and `^FX` data is always one argument covering the whole field.
 *
 * Arguments that contain a placeholder are checked with the values substituted instead, by
 * `render()` and `check()` on templates compiled with `ZPLTemplate.tryCompile(source, policy)`.
 */
export interface ZPLArgumentRule {
  type?: 'string' | 'number' | 'integer';
  required?: boolean;
  min?: number;
  max?: number;
  maxLength?: number;
  values?: readonly string[];
  pattern?: RegExp;
}

/** A problem returned by a command-specific policy callback. */
export interface ZPLCommandIssue {
  code: string;
  message: string;
  severity?: 'error' | 'warning';
  argumentIndex?: number;
  variable?: string;
}

/** Declarative and custom validation for a command's arguments. */
export interface ZPLCommandRule {
  minArguments?: number;
  maxArguments?: number;
  arguments?: readonly ZPLArgumentRule[];
  /**
   * Custom checks. For a command that contains placeholders, this runs when the values are known,
   * from `render()` and `check()` on templates compiled with `ZPLTemplate.tryCompile(source,
   * policy)`, and receives the command with the values substituted. Only errors fail there.
   */
  validate?: (command: ZPLParsedCommand) => readonly ZPLCommandIssue[] | void;
}

/** Reusable restrictions applied to a ZPL template. */
export interface ZPLValidationPolicy {
  commands?: {
    /** Command names may include their marker (`^FO`) or omit it (`FO`). */
    allowed?: readonly string[] | ReadonlySet<string>;
    /** Apply built-in and custom argument schemas. */
    validateArguments?: boolean;
    /** Custom rules keyed by marked (`^FO`) or unmarked (`FO`) command name. */
    rules?: Readonly<Record<string, ZPLCommandRule>>;
  };
  variables?: {
    /**
     * `{{{raw}}}` placeholders are inserted unescaped, so their values can carry any command.
     * Defaults to `'forbid'` when `commands.allowed` is set, otherwise `'allow'`.
     */
    raw?: 'allow' | 'forbid';
    /** Forbid escaped and raw placeholders in command arguments (field data is exempt). */
    commandArguments?: 'allow' | 'forbid';
  };
  labels?: {
    min?: number;
    max?: number;
  };
}

/** Result returned by {@link validateZPLTemplate}. */
export interface ZPLValidationResult {
  ok: boolean;
  diagnostics: readonly ZPLDiagnostic[];
  commands: readonly ZPLParsedCommand[];
}

interface Placeholder {
  key: string;
  raw: boolean;
  span: ZPLDiagnosticSpan;
}

/**
 * A command whose rule can only be checked once placeholder values are known.
 * @internal
 */
export interface ZPLCommandConstraint {
  mark: '^' | '~';
  name: string;
  rule: ZPLCommandRule;
  /** The command's params as literal text and placeholders, in source order. */
  parts: ReadonlyArray<string | { key: string; raw: boolean }>;
  /** Set for ^FD/^FV: values are escaped as rendered, with the field's ^FH indicator, if any. */
  field?: { indicator: string | null };
}

/** @internal */
export interface ZPLConstraintFailure {
  message: string;
  /** Variables in the failing argument, or every variable in the command. */
  keys: readonly string[];
}

/** @internal */
export interface ZPLTemplateAnalysis extends ZPLValidationResult {
  constraints: readonly ZPLCommandConstraint[];
  /** False when the policy rejects the bare ^FH that rendering adds to escape values. */
  fieldHexAllowed: boolean;
}

interface ScannedTemplate {
  commands: ZPLParsedCommand[];
  /** The ^FH indicator in effect for each ^FD/^FV command, or null. */
  fieldIndicators: Map<ZPLParsedCommand, string | null>;
  diagnostics: ZPLDiagnostic[];
  placeholders: Placeholder[];
  labelCount: number;
}

const TEMPLATE_PLACEHOLDER =
  /\{\{\{[ \t\n\r\f\v]*([\w$]+)[ \t\n\r\f\v]*\}\}\}|\{\{[ \t\n\r\f\v]*([\w$]+)[ \t\n\r\f\v]*\}\}/g;

const DIGITS = /^\d+$/;

const isWholeInteger = (value: string): boolean =>
  DIGITS.test(value.startsWith('-') ? value.slice(1) : value);

const isWholeNumber = (value: string): boolean => {
  const unsigned = value.startsWith('-') ? value.slice(1) : value;
  const [integer, fraction, ...rest] = unsigned.split('.');
  if (rest.length > 0) return false;
  if (fraction === undefined) return DIGITS.test(integer);
  return (integer === '' || DIGITS.test(integer)) && DIGITS.test(fraction);
};

const noArguments: ZPLCommandRule = { maxArguments: 0 };
const nonNegativeInteger: ZPLArgumentRule = { type: 'integer', min: 0 };
const PARSING_STATE_COMMANDS = new Set(['^CC', '~CC', '^CT', '~CT', '^CD', '~CD']);
/** Commands that change the ^ and ~ prefixes, which escaping of placeholder values relies on. */
const PREFIX_COMMANDS = new Set(['CC', 'CT']);
/** Commands whose data runs to the next command as a single argument. */
const FIELD_DATA_COMMANDS = new Set(['FD', 'FV', 'FX']);
/** Fields that must be closed by ^FS before the next command. */
const FIELD_COMMANDS = new Set(['^FD', '^FV']);

const stripLineBreaks = (value: string): string => value.replace(/[\r\n]/g, '');

/** Printers ignore CR and LF in arguments. Trailing spaces are dropped, except that a space is a
 * valid ^FH indicator, and field data is kept exactly as written. */
const normalizeArgument = (name: string, value: string): string => {
  if (FIELD_DATA_COMMANDS.has(name)) return value;
  return name === 'FH' ? stripLineBreaks(value) : stripLineBreaks(value).trimEnd();
};

/**
 * Schemas intentionally cover commands emitted by fluent-zpl. Consumers can override or extend
 * them with `commands.rules`; application limits still belong in the consumer policy.
 */
export const ZPL_COMMAND_RULES: Readonly<Record<string, ZPLCommandRule>> = Object.freeze({
  '^XA': noArguments,
  '^XZ': noArguments,
  '^FS': noArguments,
  '^FO': {
    minArguments: 2,
    maxArguments: 3,
    arguments: [nonNegativeInteger, nonNegativeInteger, { values: ['0', '1', '2'] }],
  },
  '^LH': {
    maxArguments: 2,
    arguments: [nonNegativeInteger, nonNegativeInteger],
  },
  '^LL': { minArguments: 1, maxArguments: 1, arguments: [nonNegativeInteger] },
  '^PW': { minArguments: 1, maxArguments: 1, arguments: [nonNegativeInteger] },
  '^PQ': {
    minArguments: 1,
    maxArguments: 4,
    arguments: [
      { type: 'integer', min: 1 },
      nonNegativeInteger,
      nonNegativeInteger,
      { values: ['Y', 'N'] },
    ],
  },
  '~TA': { minArguments: 1, maxArguments: 1, arguments: [{ type: 'integer' }] },
  '^FD': {},
  '^FV': {},
  '^FX': {},
  '^FH': { maxArguments: 1 },
  '^A': {},
  '^B': {},
  '^B3': {},
  '^B7': {},
  '^B8': {},
  '^BC': {},
  '^BE': {},
  '^BI': {},
  '^BQ': {},
  '^BX': {},
  '^BY': {},
  '^CF': {},
  '^CI': {},
  '^FB': {},
  '^FR': {},
  '^GB': {},
  '^GC': {},
  '^GD': {},
  '^GE': {},
  '^GF': {},
  '^JU': {},
  '^MD': {},
  '^MM': {},
  '^MN': {},
  '^PM': {},
  '^PO': {},
  '^PR': {},
  '^RF': {},
  '^XG': {},
  '~DG': {},
});

const diagnostic = (
  code: string,
  message: string,
  span: ZPLDiagnosticSpan,
  extra: Partial<ZPLDiagnostic> = {},
): ZPLDiagnostic => ({ code, severity: 'error', message, span, ...extra });

const commandKey = (value: string): string => value.trim().toUpperCase();

const containsSpan = (outer: ZPLDiagnosticSpan, inner: ZPLDiagnosticSpan): boolean =>
  inner.start >= outer.start && inner.end <= outer.end;

const splitArguments = (
  source: string,
  start: number,
  end: number,
  commaDelimited: boolean,
): { values: string[]; spans: ZPLDiagnosticSpan[] } => {
  if (start === end) return { values: [], spans: [] };
  const values: string[] = [];
  const spans: ZPLDiagnosticSpan[] = [];
  let argumentStart = start;
  for (let i = start; i <= end; i++) {
    if (i !== end && (!commaDelimited || source[i] !== ',')) continue;
    values.push(source.slice(argumentStart, i));
    spans.push({ start: argumentStart, end: i });
    argumentStart = i + 1;
  }
  return { values, spans };
};

const scanPlaceholders = (
  source: string,
): { placeholders: Placeholder[]; masked: string; diagnostics: ZPLDiagnostic[] } => {
  const placeholders: Placeholder[] = [];
  // split('') preserves JavaScript UTF-16 offsets; code-point iteration would not.
  const chars = source.split('');
  TEMPLATE_PLACEHOLDER.lastIndex = 0;
  for (const match of source.matchAll(TEMPLATE_PLACEHOLDER)) {
    const start = match.index;
    const end = start + match[0].length;
    placeholders.push({
      key: (match[1] ?? match[2]) as string,
      raw: match[1] !== undefined,
      span: { start, end },
    });
    for (let i = start; i < end; i++) chars[i] = ' ';
  }

  const masked = chars.join('');
  const stray = masked.indexOf('{{');
  const diagnostics =
    stray === -1
      ? []
      : [
          diagnostic(
            'ZPL_MALFORMED_PLACEHOLDER',
            `Malformed placeholder near "${source.slice(stray, stray + 20)}"`,
            { start: stray, end: Math.min(source.length, stray + 2) },
          ),
        ];
  return { placeholders, masked, diagnostics };
};

/** Printers ignore CR and LF in the command stream, even inside a command name. */
const skipLineBreaks = (text: string, from: number): number => {
  let i = from;
  while (text[i] === '\r' || text[i] === '\n') i++;
  return i;
};

const nextCommandStart = (source: string, from: number): number => {
  for (let i = from; i < source.length; i++) {
    if (source[i] === '^' || source[i] === '~') return i;
  }
  return source.length;
};

const makeCommand = (
  source: string,
  mark: '^' | '~',
  name: string,
  start: number,
  headEnd: number,
  end: number,
): ZPLParsedCommand => {
  // Field data is free text: commas in it do not separate arguments.
  const args = splitArguments(source, headEnd, end, !FIELD_DATA_COMMANDS.has(name));
  const values = args.values.map((value) => normalizeArgument(name, value));
  return {
    command: `${mark}${name}`,
    mark,
    name,
    params: source.slice(headEnd, end),
    arguments: values.length === 1 && values[0] === '' ? [] : values,
    span: { start, end },
    argumentSpans: args.spans,
  };
};

const scanTemplate = (source: string): ScannedTemplate => {
  const placeholderScan = scanPlaceholders(source);
  const { masked, placeholders } = placeholderScan;
  const diagnostics = [...placeholderScan.diagnostics];
  const placeholderAt = new Map(placeholders.map((item) => [item.span.start, item]));
  const commands: ZPLParsedCommand[] = [];
  let labelCount = 0;
  let openLabel: ZPLParsedCommand | undefined;
  let openField: ZPLParsedCommand | undefined;
  let fieldHex: string | null = null;
  const fieldIndicators = new Map<ZPLParsedCommand, string | null>();
  let i = 0;

  while (i < masked.length) {
    if (masked[i] !== '^' && masked[i] !== '~') {
      const end = nextCommandStart(masked, i);
      if (/\S/.test(masked.slice(i, end))) {
        diagnostics.push(
          diagnostic('ZPL_RAW_CONTENT', 'Raw content appears outside a ZPL command.', {
            start: i,
            end,
          }),
        );
      }
      i = end;
      continue;
    }

    const start = i;
    const mark = masked[i] as '^' | '~';
    i = skipLineBreaks(masked, i + 1);
    const first = masked[i];
    if (first === undefined || !/[A-Za-z]/.test(first)) {
      diagnostics.push(
        diagnostic('ZPL_MALFORMED_COMMAND', `Malformed ZPL command at offset ${start}.`, {
          start,
          end: Math.min(source.length, start + 2),
        }),
      );
      continue;
    }

    // ^A is the font command: the character after it selects the font and is an argument. ^A@
    // is a different command, and ~A is not a font command.
    let name = first;
    i++;
    const second = skipLineBreaks(masked, i);
    const isFontSelector = mark === '^' && name.toUpperCase() === 'A' && masked[second] !== '@';
    if (!isFontSelector && second < masked.length && /[A-Za-z0-9@]/.test(masked[second])) {
      name += masked[second];
      i = second + 1;
    }
    name = name.toUpperCase();
    const headEnd = i;

    // Compilation reads command names exactly as written, while printers ignore line breaks and
    // case. Names spelled any other way would be read differently by the two.
    if (source.slice(start + 1, headEnd) !== name) {
      diagnostics.push(
        diagnostic(
          'ZPL_AMBIGUOUS_COMMAND_NAME',
          `Write ${mark}${name} in upper case without line breaks: compilation reads command names exactly as written, so it would read this one differently from a printer.`,
          { start, end: headEnd },
          { command: `${mark}${name}` },
        ),
      );
    }

    // A value right after a one-letter name would extend it: ^B{{n}} renders as ^B3.
    const joined =
      name.length === 1 && !isFontSelector
        ? placeholderAt.get(skipLineBreaks(masked, headEnd))
        : undefined;
    if (joined) {
      diagnostics.push(
        diagnostic(
          'ZPL_VARIABLE_IN_COMMAND_NAME',
          `Variable ${joined.raw ? `{{{${joined.key}}}}` : `{{${joined.key}}}`} cannot follow ${mark}${name} directly: its value would become part of the command name.`,
          joined.span,
          { command: `${mark}${name}`, variable: joined.key },
        ),
      );
    }

    // Printers start a new command at every ^ or ~, including inside ^FD data, so field data
    // ends at the next command rather than at ^FS. Commands hidden in a field are validated.
    const end = nextCommandStart(masked, i);
    const command = makeCommand(source, mark, name, start, headEnd, end);
    commands.push(command);
    i = end;

    if (openField && command.command !== '^FS') {
      diagnostics.push(
        diagnostic(
          'ZPL_UNTERMINATED_FIELD',
          `${openField.command} field data must end with ^FS; found ${command.command}.`,
          openField.span,
          { command: openField.command },
        ),
      );
    }
    openField = FIELD_COMMANDS.has(command.command) ? command : undefined;

    // Track the ^FH indicator the same way compilation does: it applies until ^FS or ^XA.
    if (command.command === '^FS' || command.command === '^XA') fieldHex = null;
    else if (command.command === '^FH') fieldHex = stripLineBreaks(command.params)[0] ?? '_';
    else if (openField) fieldIndicators.set(command, fieldHex);

    if (command.command === '^XA') {
      labelCount++;
      if (openLabel) {
        diagnostics.push(
          diagnostic(
            'ZPL_NESTED_LABEL',
            'A label cannot begin before the previous ^XA is closed.',
            command.span,
            {
              command: '^XA',
            },
          ),
        );
      }
      openLabel = command;
    } else if (command.command === '^XZ') {
      if (!openLabel) {
        diagnostics.push(
          diagnostic('ZPL_UNMATCHED_LABEL_END', '^XZ does not have a matching ^XA.', command.span, {
            command: '^XZ',
          }),
        );
      }
      openLabel = undefined;
    }
  }

  if (openField) {
    diagnostics.push(
      diagnostic(
        'ZPL_UNTERMINATED_FIELD',
        `${openField.command} field is missing its terminating ^FS.`,
        openField.span,
        { command: openField.command },
      ),
    );
  }
  if (openLabel) {
    diagnostics.push(
      diagnostic('ZPL_UNTERMINATED_LABEL', '^XA does not have a matching ^XZ.', openLabel.span, {
        command: '^XA',
      }),
    );
  }

  return { commands, fieldIndicators, diagnostics, placeholders, labelCount };
};

const resolveRule = (
  command: ZPLParsedCommand,
  customRules: Readonly<Record<string, ZPLCommandRule>> | undefined,
): ZPLCommandRule | undefined => {
  const builtIn = ZPL_COMMAND_RULES[command.command];
  if (customRules) {
    for (const [key, rule] of Object.entries(customRules)) {
      const normalized = commandKey(key);
      if (normalized === command.command || normalized === command.name) {
        return builtIn ? { ...builtIn, ...rule } : rule;
      }
    }
  }
  return builtIn;
};

/** Placeholders inside `span`, in source order. `placeholders` must be sorted by start. */
const placeholdersIn = (
  placeholders: readonly Placeholder[],
  span: ZPLDiagnosticSpan,
): Placeholder[] => {
  let low = 0;
  let high = placeholders.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (placeholders[middle].span.start < span.start) low = middle + 1;
    else high = middle;
  }
  const found: Placeholder[] = [];
  for (let i = low; i < placeholders.length && placeholders[i].span.end <= span.end; i++) {
    found.push(placeholders[i]);
  }
  return found;
};

/** The span of a command's params, after its name. */
const paramsSpan = (command: ZPLParsedCommand): ZPLDiagnosticSpan => ({
  start: command.span.end - command.params.length,
  end: command.span.end,
});

const buildConstraint = (
  source: string,
  scan: ScannedTemplate,
  command: ZPLParsedCommand,
  rule: ZPLCommandRule,
  placeholders: readonly Placeholder[],
): ZPLCommandConstraint => {
  const parts: Array<string | { key: string; raw: boolean }> = [];
  let cursor = paramsSpan(command).start;
  for (const placeholder of placeholders) {
    parts.push(source.slice(cursor, placeholder.span.start), {
      key: placeholder.key,
      raw: placeholder.raw,
    });
    cursor = placeholder.span.end;
  }
  parts.push(source.slice(cursor, command.span.end));
  const indicator = scan.fieldIndicators.get(command);
  return {
    mark: command.mark,
    name: command.name,
    rule,
    parts: parts.filter((part) => part !== ''),
    ...(indicator === undefined ? {} : { field: { indicator } }),
  };
};

const findContainingCommand = (
  commands: readonly ZPLParsedCommand[],
  span: ZPLDiagnosticSpan,
): ZPLParsedCommand | undefined => {
  let low = 0;
  let high = commands.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (commands[middle].span.start <= span.start) low = middle + 1;
    else high = middle;
  }
  const candidate = commands[low - 1];
  return candidate && containsSpan(candidate.span, span) ? candidate : undefined;
};

const validateArgument = (value: string, rule: ZPLArgumentRule): string | undefined => {
  if (value === '') return rule.required ? 'is required' : undefined;
  if (rule.maxLength !== undefined && value.length > rule.maxLength) {
    return `must be at most ${rule.maxLength} characters`;
  }
  if (
    rule.values &&
    !rule.values.some((allowed) => allowed.toUpperCase() === value.toUpperCase())
  ) {
    return `must be one of ${rule.values.join(', ')}`;
  }
  if (rule.pattern) {
    rule.pattern.lastIndex = 0;
    const matches = rule.pattern.test(value);
    rule.pattern.lastIndex = 0;
    if (!matches) return `does not match ${String(rule.pattern)}`;
  }
  if (rule.type === 'integer' && !isWholeInteger(value)) return 'must be an integer';
  if (rule.type === 'number' && !isWholeNumber(value)) return 'must be numeric';
  if (rule.type === 'integer' || rule.type === 'number') {
    const numeric = Number(value);
    if (rule.min !== undefined && numeric < rule.min) return `must be at least ${rule.min}`;
    if (rule.max !== undefined && numeric > rule.max) return `must be at most ${rule.max}`;
  }
  return undefined;
};

const issueSpan = (command: ZPLParsedCommand, argumentIndex: number | undefined) =>
  argumentIndex === undefined
    ? command.span
    : (command.argumentSpans[argumentIndex] ?? command.span);

/**
 * Apply `rule` to `command`. Arguments containing one of `placeholders` (the command's own) are
 * skipped, and so is the callback when there are any: they are checked once values are known.
 * A raw placeholder can add or remove arguments, so then nothing is checked until render time.
 */
const validateCommandArguments = (
  command: ZPLParsedCommand,
  rule: ZPLCommandRule,
  placeholders: readonly Placeholder[],
  diagnostics: ZPLDiagnostic[],
): void => {
  if (placeholders.some(({ raw }) => raw)) return;
  const count = command.arguments.length;
  if (rule.minArguments !== undefined && count < rule.minArguments) {
    diagnostics.push(
      diagnostic(
        'ZPL_TOO_FEW_ARGUMENTS',
        `${command.command} requires at least ${rule.minArguments} argument(s); got ${count}.`,
        command.span,
        { command: command.command },
      ),
    );
  }
  if (rule.maxArguments !== undefined && count > rule.maxArguments) {
    diagnostics.push(
      diagnostic(
        'ZPL_TOO_MANY_ARGUMENTS',
        `${command.command} accepts at most ${rule.maxArguments} argument(s); got ${count}.`,
        command.span,
        { command: command.command },
      ),
    );
  }

  rule.arguments?.forEach((argumentRule, argumentIndex) => {
    const span = command.argumentSpans[argumentIndex];
    if (span && placeholdersIn(placeholders, span).length > 0) return;
    const value = command.arguments[argumentIndex] ?? '';
    const problem = validateArgument(value, argumentRule);
    if (!problem) return;
    diagnostics.push(
      diagnostic(
        'ZPL_INVALID_ARGUMENT',
        `Argument ${argumentIndex} for ${command.command} ${problem}.`,
        issueSpan(command, argumentIndex),
        { command: command.command, argumentIndex },
      ),
    );
  });

  if (placeholders.length > 0) return;
  for (const issue of rule.validate?.(command) ?? []) {
    diagnostics.push({
      code: issue.code,
      severity: issue.severity ?? 'error',
      message: issue.message,
      span: issueSpan(command, issue.argumentIndex),
      command: command.command,
      argumentIndex: issue.argumentIndex,
      variable: issue.variable,
    });
  }
};

/**
 * Validate a command with placeholder values substituted, exactly as it will be rendered.
 * Returns one failure per error.
 * @internal
 */
export const checkCommandConstraint = (
  constraint: ZPLCommandConstraint,
  lookup: (key: string) => string,
): ZPLConstraintFailure[] => {
  const parts = constraint.parts.map((part): FieldText & { key?: string } =>
    typeof part === 'string'
      ? { text: part, kind: 'literal' }
      : { text: lookup(part.key), kind: part.raw ? 'raw' : 'escaped', key: part.key },
  );
  // Field values are checked as printed: hex-escaped, with literal text escaped as needed.
  const texts = constraint.field
    ? escapeField(parts, constraint.field.indicator).texts
    : parts.map((part) => part.text);

  const head = `${constraint.mark}${constraint.name}`;
  let text = head;
  const values: Array<{ key: string; span: ZPLDiagnosticSpan }> = [];
  parts.forEach((part, index) => {
    if (part.key !== undefined) {
      values.push({
        key: part.key,
        span: { start: text.length, end: text.length + texts[index].length },
      });
    }
    text += texts[index];
  });

  // The font a value selects must not be @, which would turn ^A into the ^A@ command. A literal
  // @ there is scanned as ^A@, so the values up to it put it there.
  const font = skipLineBreaks(text, head.length);
  if (head === '^A' && text[font] === '@') {
    const keys = values.filter(({ span }) => span.start <= font).map(({ key }) => key);
    return [
      {
        message: 'The values would turn ^A into ^A@, a different command. Write ^A@ to use it.',
        keys: [...new Set(keys)],
      },
    ];
  }

  const command = makeCommand(text, constraint.mark, constraint.name, 0, head.length, text.length);
  const diagnostics: ZPLDiagnostic[] = [];
  validateCommandArguments(command, constraint.rule, [], diagnostics);

  const allKeys = [...new Set(values.map(({ key }) => key))];
  return diagnostics
    .filter(({ severity }) => severity === 'error')
    .map(({ message, argumentIndex }) => {
      if (argumentIndex === undefined) return { message, keys: allKeys };
      const span = command.argumentSpans[argumentIndex];
      const inArgument = span ? values.filter((value) => containsSpan(span, value.span)) : [];
      const got = command.arguments[argumentIndex] ?? '';
      return {
        message: `${message.replace(/\.$/, '')}; got "${got}".`,
        keys: inArgument.length > 0 ? [...new Set(inArgument.map(({ key }) => key))] : allKeys,
      };
    });
};

/** Whether the bare `^FH` that rendering adds passes the policy's `^FH` rule. */
const bareFieldHexPasses = (rules: Readonly<Record<string, ZPLCommandRule>> | undefined) => {
  const command = makeCommand('^FH', '^', 'FH', 0, 3, 3);
  // ^FH has a built-in rule, so one always resolves.
  const rule = resolveRule(command, rules) as ZPLCommandRule;
  const found: ZPLDiagnostic[] = [];
  validateCommandArguments(command, rule, [], found);
  return found.every(({ severity }) => severity !== 'error');
};

/** Validate a template's syntax, variables, commands, arguments and label count. */
export function validateZPLTemplate(
  source: string,
  policy?: ZPLValidationPolicy,
): ZPLValidationResult {
  const { ok, diagnostics, commands } = analyzeZPLTemplate(source, policy);
  return { ok, diagnostics, commands };
}

/**
 * {@link validateZPLTemplate}, plus the argument rules that must be checked at render time.
 * @internal
 */
export function analyzeZPLTemplate(
  source: string,
  policy?: ZPLValidationPolicy,
): ZPLTemplateAnalysis {
  const scan = scanTemplate(source);
  // Without a policy, only what compile() has always rejected is checked: placeholder syntax, and
  // prefix changes when values are escaped (^CT! would let a value carry !JA, for example).
  if (!policy) {
    const diagnostics = scan.diagnostics.filter(
      (item) => item.code === 'ZPL_MALFORMED_PLACEHOLDER',
    );
    if (scan.placeholders.some(({ raw }) => !raw)) {
      for (const command of scan.commands) {
        if (!PREFIX_COMMANDS.has(command.name)) continue;
        const span = { start: command.span.start, end: paramsSpan(command).start };
        const name = stripLineBreaks(source.slice(span.start, span.end));
        diagnostics.push(
          diagnostic(
            'ZPL_UNSAFE_PREFIX_COMMAND',
            `${name} changes a ZPL prefix character, so placeholder values cannot be escaped safely. Remove it, or use only {{{raw}}} placeholders.`,
            span,
            { command: command.command },
          ),
        );
      }
    }
    return {
      ok: diagnostics.length === 0,
      diagnostics,
      commands: scan.commands,
      constraints: [],
      fieldHexAllowed: true,
    };
  }

  const diagnostics = [...scan.diagnostics];
  const constraints: ZPLCommandConstraint[] = [];
  const allowed = policy.commands?.allowed
    ? new Set([...policy.commands.allowed].map(commandKey))
    : undefined;
  const isAllowed = (command: string, name: string) =>
    !allowed || allowed.has(command) || allowed.has(name);
  // Raw values bypass escaping, so an allowlist means nothing unless they are forbidden.
  const rawPolicy = policy.variables?.raw ?? (allowed ? 'forbid' : 'allow');

  for (const command of scan.commands) {
    if (PARSING_STATE_COMMANDS.has(command.command)) {
      diagnostics.push(
        diagnostic(
          'ZPL_UNSAFE_PREFIX_COMMAND',
          `${command.command} changes ZPL parsing characters and cannot be validated safely.`,
          command.span,
          { command: command.command },
        ),
      );
      continue;
    }
    if (!isAllowed(command.command, command.name)) {
      diagnostics.push(
        diagnostic(
          'ZPL_COMMAND_NOT_ALLOWED',
          `${command.command} is not allowed by this validation policy.`,
          command.span,
          { command: command.command },
        ),
      );
      continue;
    }

    const placeholders = placeholdersIn(scan.placeholders, paramsSpan(command));
    let rule: ZPLCommandRule | undefined;
    if (policy.commands?.validateArguments) {
      rule = resolveRule(command, policy.commands.rules);
      if (!rule) {
        diagnostics.push(
          diagnostic(
            'ZPL_UNRECOGNIZED_COMMAND',
            `${command.command} has no registered argument schema.`,
            command.span,
            { command: command.command },
          ),
        );
        continue;
      }
      validateCommandArguments(command, rule, placeholders, diagnostics);
    }
    // ^A values are always checked at render time: they must not turn it into ^A@.
    if (placeholders.length > 0 && (rule || command.command === '^A')) {
      constraints.push(buildConstraint(source, scan, command, rule ?? {}, placeholders));
    }
  }

  for (const placeholder of scan.placeholders) {
    const command = findContainingCommand(scan.commands, placeholder.span);
    if (placeholder.raw && rawPolicy === 'forbid') {
      diagnostics.push(
        diagnostic(
          'ZPL_RAW_VARIABLE_FORBIDDEN',
          `Raw variable {{{${placeholder.key}}}} is not allowed by this validation policy.`,
          placeholder.span,
          { command: command?.command, variable: placeholder.key },
        ),
      );
      continue;
    }

    const isField = command?.command === '^FD' || command?.command === '^FV';
    if (command && !isField && policy.variables?.commandArguments === 'forbid') {
      const text = placeholder.raw ? `{{{${placeholder.key}}}}` : `{{${placeholder.key}}}`;
      // Argument spans cover all of a command's params, so one contains the placeholder.
      const argumentIndex = command.argumentSpans.findIndex((span) =>
        containsSpan(span, placeholder.span),
      );
      diagnostics.push(
        diagnostic(
          'ZPL_COMMAND_VARIABLE_FORBIDDEN',
          `Variable ${text} is not allowed in ${command.command} arguments.`,
          placeholder.span,
          {
            command: command.command,
            argumentIndex,
            variable: placeholder.key,
          },
        ),
      );
    }
  }

  const minLabels = policy.labels?.min;
  const maxLabels = policy.labels?.max;
  if (minLabels !== undefined && scan.labelCount < minLabels) {
    diagnostics.push(
      diagnostic(
        'ZPL_TOO_FEW_LABELS',
        `Expected at least ${minLabels} label(s); found ${scan.labelCount}.`,
        { start: 0, end: source.length },
      ),
    );
  }
  if (maxLabels !== undefined && scan.labelCount > maxLabels) {
    diagnostics.push(
      diagnostic(
        'ZPL_TOO_MANY_LABELS',
        `Expected at most ${maxLabels} label(s); found ${scan.labelCount}.`,
        { start: 0, end: source.length },
      ),
    );
  }

  return {
    ok: diagnostics.every((item) => item.severity !== 'error'),
    diagnostics,
    commands: scan.commands,
    constraints,
    fieldHexAllowed:
      isAllowed('^FH', 'FH') &&
      (!policy.commands?.validateArguments || bareFieldHexPasses(policy.commands.rules)),
  };
}
