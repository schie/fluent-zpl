import type {
  ZPLArgumentRule,
  ZPLDiagnostic,
  ZPLValidationPolicy,
} from '../../src/core/validation.js';
import { validateZPLTemplate } from '../../src/core/validation.js';

const codes = (diagnostics: readonly ZPLDiagnostic[]) => diagnostics.map(({ code }) => code);

describe('validateZPLTemplate', () => {
  describe('commands hidden in field data', () => {
    const policy: ZPLValidationPolicy = {
      commands: { allowed: ['^XA', '^FD', '^FS', '^XZ'] },
    };

    test('validates ^ and ~ commands inside ^FD data against the allowlist', () => {
      const result = validateZPLTemplate('^XA^FDhi~JR^JUF^DFR:X.ZPL^FS^XZ', policy);

      expect(result.ok).toBe(false);
      expect(result.commands.map(({ command }) => command)).toEqual([
        '^XA',
        '^FD',
        '~JR',
        '^JU',
        '^DF',
        '^FS',
        '^XZ',
      ]);
      expect(result.diagnostics).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: 'ZPL_UNTERMINATED_FIELD',
            command: '^FD',
            message: '^FD field data must end with ^FS; found ~JR.',
            span: { start: 3, end: 8 },
          }),
          expect.objectContaining({ code: 'ZPL_COMMAND_NOT_ALLOWED', command: '~JR' }),
          expect.objectContaining({ code: 'ZPL_COMMAND_NOT_ALLOWED', command: '^JU' }),
          expect.objectContaining({ code: 'ZPL_COMMAND_NOT_ALLOWED', command: '^DF' }),
        ]),
      );
    });

    test('rejects a prefix-changing command hidden in a field', () => {
      const result = validateZPLTemplate('^XA^FDx^CT!^FS^XZ', {
        commands: { allowed: ['^XA', '^FD', '^CT', '^FS', '^XZ'] },
      });

      expect(codes(result.diagnostics)).toEqual([
        'ZPL_UNTERMINATED_FIELD',
        'ZPL_UNSAFE_PREFIX_COMMAND',
      ]);
    });

    test('requires ^FV to be closed by ^FS', () => {
      expect(codes(validateZPLTemplate('^XA^FVx^XZ', {}).diagnostics)).toEqual([
        'ZPL_UNTERMINATED_FIELD',
      ]);
      expect(validateZPLTemplate('^XA^FVx^FS^XZ', {}).ok).toBe(true);
    });

    test('reports a field left open at the end of the source', () => {
      const result = validateZPLTemplate('^XA^FDx', {});

      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({
          code: 'ZPL_UNTERMINATED_FIELD',
          message: '^FD field is missing its terminating ^FS.',
          span: { start: 3, end: 7 },
        }),
      );
    });
  });

  describe('field data arguments', () => {
    test('treats ^FD, ^FV and ^FX data as one argument, commas included', () => {
      const result = validateZPLTemplate('^XA^FDa, b^FS^FVc,d^FS^FXe,f^XZ', {});

      expect(result.commands.find(({ command }) => command === '^FD')).toMatchObject({
        arguments: ['a, b'],
        argumentSpans: [{ start: 6, end: 10 }],
      });
      expect(result.commands.find(({ command }) => command === '^FV')?.arguments).toEqual(['c,d']);
      expect(result.commands.find(({ command }) => command === '^FX')?.arguments).toEqual(['e,f']);
    });

    test('applies field data rules to the whole field', () => {
      const policy: ZPLValidationPolicy = {
        commands: { validateArguments: true, rules: { '^FD': { arguments: [{ maxLength: 20 }] } } },
      };

      const result = validateZPLTemplate(`^XA^FDshort,${'x'.repeat(100)}^FS^XZ`, policy);
      expect(result.diagnostics).toEqual([
        expect.objectContaining({
          code: 'ZPL_INVALID_ARGUMENT',
          command: '^FD',
          argumentIndex: 0,
          message: 'Argument 0 for ^FD must be at most 20 characters.',
        }),
      ]);
      expect(validateZPLTemplate('^XA^FDshort,ok^FS^XZ', policy).ok).toBe(true);
    });

    test('an empty field has no arguments', () => {
      const result = validateZPLTemplate('^XA^FD^FS^XZ', {});
      expect(result.commands[1].arguments).toEqual([]);
    });
  });

  describe('^FH arguments', () => {
    const fieldHex = (source: string, argument: ZPLArgumentRule) =>
      validateZPLTemplate(source, {
        commands: { validateArguments: true, rules: { '^FH': { arguments: [argument] } } },
      });

    test('ignore line breaks, as printers do', () => {
      expect(fieldHex('^XA^FH\r\n#^FDx^FS^XZ', { values: ['#'] }).ok).toBe(true);
      expect(fieldHex('^XA^FH\r\n^FDx^FS^XZ', { required: true }).diagnostics).toEqual([
        expect.objectContaining({ code: 'ZPL_INVALID_ARGUMENT', command: '^FH', argumentIndex: 0 }),
      ]);
    });

    test('keep a space indicator', () => {
      const result = fieldHex('^XA^FH \n^FDx^FS^XZ', { values: [' '] });
      expect(result.ok).toBe(true);
      expect(result.commands[1].arguments).toEqual([' ']);
    });
  });

  describe('raw placeholders', () => {
    test('are forbidden by default when an allowlist is set', () => {
      const result = validateZPLTemplate('^XA^FD{{{p}}}^FS^XZ', {
        commands: { allowed: ['^XA', '^FD', '^FS', '^XZ'] },
      });

      expect(result.diagnostics).toEqual([
        expect.objectContaining({
          code: 'ZPL_RAW_VARIABLE_FORBIDDEN',
          command: '^FD',
          variable: 'p',
        }),
      ]);
    });

    test('are allowed by default without an allowlist', () => {
      expect(validateZPLTemplate('^XA^FD{{{p}}}^FS^XZ', {}).ok).toBe(true);
    });

    test('can be allowed explicitly alongside an allowlist', () => {
      const result = validateZPLTemplate('^XA^FD{{{p}}}^FS^XZ', {
        commands: { allowed: ['^XA', '^FD', '^FS', '^XZ'] },
        variables: { raw: 'allow' },
      });
      expect(result.ok).toBe(true);
    });

    test('in command arguments are rejected by commandArguments: forbid', () => {
      const result = validateZPLTemplate('^XA^FO{{{p}}},10^FDx^FS^XZ', {
        commands: { allowed: ['^XA', '^FO', '^FD', '^FS', '^XZ'] },
        variables: { raw: 'allow', commandArguments: 'forbid' },
      });

      expect(result.diagnostics).toEqual([
        expect.objectContaining({
          code: 'ZPL_COMMAND_VARIABLE_FORBIDDEN',
          message: 'Variable {{{p}}} is not allowed in ^FO arguments.',
          command: '^FO',
          argumentIndex: 0,
          variable: 'p',
          span: { start: 6, end: 13 },
        }),
      ]);
    });
  });

  describe('commandArguments: forbid', () => {
    const policy: ZPLValidationPolicy = { variables: { commandArguments: 'forbid' } };

    test('allows variables in field data', () => {
      expect(validateZPLTemplate('^XA^FD{{a}}^FS^FV{{b}}^FS^XZ', policy).ok).toBe(true);
    });

    test('ignores placeholders outside any command', () => {
      expect(validateZPLTemplate('{{{a}}}^XA^XZ', policy).ok).toBe(true);
    });

    test('reports the argument that holds the variable', () => {
      const result = validateZPLTemplate('^XA^GB10,{{h}}^XZ', policy);
      expect(result.diagnostics).toEqual([
        expect.objectContaining({ code: 'ZPL_COMMAND_VARIABLE_FORBIDDEN', argumentIndex: 1 }),
      ]);
    });
  });

  describe('argument rules', () => {
    const validate = (source: string, rule: ZPLValidationPolicy['commands']) =>
      validateZPLTemplate(source, { commands: { validateArguments: true, ...rule } });

    const ruleFor = (argument: ZPLArgumentRule) => ({
      rules: { '^ZQ': { arguments: [argument] } },
    });

    test.each([
      ['1.5', { type: 'number' } as const, undefined],
      ['-.5', { type: 'number' } as const, undefined],
      ['7', { type: 'number', max: 5 } as const, 'must be at most 5'],
      ['1.2.3', { type: 'number' } as const, 'must be numeric'],
      ['1.', { type: 'number' } as const, 'must be numeric'],
      ['abc', { type: 'number' } as const, 'must be numeric'],
      ['1.5', { type: 'integer' } as const, 'must be an integer'],
      ['ab', { pattern: /^[A-Z]+$/g }, 'does not match /^[A-Z]+$/g'],
      ['AB', { pattern: /^[A-Z]+$/g }, undefined],
      ['abcdef', { maxLength: 3 }, 'must be at most 3 characters'],
      ['n', { values: ['Y', 'N'] }, undefined],
      ['X', { values: ['Y', 'N'] }, 'must be one of Y, N'],
      ['', { required: true }, 'is required'],
      ['', { type: 'integer' } as const, undefined],
    ])('%j with %j', (value, argument, problem) => {
      const result = validate(`^XA^ZQ${value}^XZ`, ruleFor(argument));
      if (problem === undefined) {
        expect(result.diagnostics).toEqual([]);
      } else {
        expect(result.diagnostics).toEqual([
          expect.objectContaining({
            code: 'ZPL_INVALID_ARGUMENT',
            message: `Argument 0 for ^ZQ ${problem}.`,
          }),
        ]);
      }
    });

    test('a global pattern gives the same answer every time', () => {
      const pattern = /^[A-Z]+$/g;
      const source = '^XA^ZQAB^XZ';
      expect(validate(source, ruleFor({ pattern })).ok).toBe(true);
      expect(validate(source, ruleFor({ pattern })).ok).toBe(true);
    });

    test('checks argument counts', () => {
      expect(codes(validate('^XA^FO10^FS^XZ', {}).diagnostics)).toEqual(['ZPL_TOO_FEW_ARGUMENTS']);
      expect(codes(validate('^XA^XZ1^XZ', {}).diagnostics)).toEqual([
        'ZPL_UNMATCHED_LABEL_END',
        'ZPL_TOO_MANY_ARGUMENTS',
      ]);
    });

    test('merges custom rules over built-in rules by marked or unmarked name', () => {
      const result = validate('^XA^FO5,5^FS^XZ', {
        rules: { fo: { arguments: [{ type: 'integer', min: 10 }] } },
      });
      // The built-in minArguments still applies; the argument rules are replaced.
      expect(result.diagnostics).toEqual([
        expect.objectContaining({ code: 'ZPL_INVALID_ARGUMENT', argumentIndex: 0 }),
      ]);
    });

    test('uses the command span for issues without a valid argument index', () => {
      const result = validate('^XA^ZQ1^XZ', {
        rules: {
          ZQ: {
            validate: () => [
              { code: 'APP_A', message: 'a' },
              { code: 'APP_B', message: 'b', argumentIndex: 5, variable: 'v' },
            ],
          },
        },
      });

      expect(result.diagnostics).toEqual([
        expect.objectContaining({ code: 'APP_A', severity: 'error', span: { start: 3, end: 7 } }),
        expect.objectContaining({ code: 'APP_B', argumentIndex: 5, span: { start: 3, end: 7 } }),
      ]);
    });

    test('a validate callback may return nothing', () => {
      expect(validate('^XA^ZQ1^XZ', { rules: { ZQ: { validate: () => undefined } } }).ok).toBe(
        true,
      );
    });

    test('defers rules for arguments that contain placeholders', () => {
      const result = validate('^XA^PQ{{n}}^FO-{{x}},0^FS^XZ', {});
      expect(result.ok).toBe(true);
    });

    test('treats ^A as the font command, with the font as an argument', () => {
      const result = validateZPLTemplate('^XA^A0N,30,30^FDx^FS^XZ', {});
      expect(result.commands[1]).toMatchObject({ command: '^A', arguments: ['0N', '30', '30'] });
    });

    test('reads ^A@ and ~A commands by their full names', () => {
      const allowed = ['^XA', '^A', '^FD', '^FS', '^XZ'];
      const result = validateZPLTemplate('^XA^A@N,30,30,E:F.TTF~AD^FDx^FS^XZ', {
        commands: { allowed },
      });

      expect(result.commands.slice(1, 3).map(({ command }) => command)).toEqual(['^A@', '~AD']);
      expect(result.diagnostics).toEqual([
        expect.objectContaining({ code: 'ZPL_COMMAND_NOT_ALLOWED', command: '^A@' }),
        expect.objectContaining({ code: 'ZPL_COMMAND_NOT_ALLOWED', command: '~AD' }),
      ]);
    });

    test('applies rules keyed by ^A@', () => {
      const result = validate('^XA^A@N,30,30^XZ', {
        rules: { '^A@': { minArguments: 4 } },
      });
      expect(result.diagnostics).toEqual([
        expect.objectContaining({ code: 'ZPL_TOO_FEW_ARGUMENTS', command: '^A@' }),
      ]);
    });
  });

  describe('placeholders in command names', () => {
    test('reject a placeholder that would extend a one-letter command', () => {
      const result = validateZPLTemplate('^XA^B{{sym}}N,100,Y,N^FDx^FS^XZ', {
        commands: { allowed: ['^XA', '^B', '^FD', '^FS', '^XZ'] },
      });

      expect(result.diagnostics).toEqual([
        expect.objectContaining({
          code: 'ZPL_VARIABLE_IN_COMMAND_NAME',
          message:
            'Variable {{sym}} cannot follow ^B directly: its value would become part of the command name.',
          command: '^B',
          variable: 'sym',
          span: { start: 5, end: 12 },
        }),
      ]);
    });

    test('name raw placeholders as raw', () => {
      const result = validateZPLTemplate('~D{{{x}}}', {});
      expect(result.diagnostics[0].message).toBe(
        'Variable {{{x}}} cannot follow ~D directly: its value would become part of the command name.',
      );
    });

    test('see through CR and LF, which printers ignore', () => {
      const result = validateZPLTemplate('^XA^B\n{{sym}}N,100,Y,N^FDx^FS^XZ', {
        commands: { allowed: ['^XA', '^B', '^FD', '^FS', '^XZ'] },
      });
      expect(result.diagnostics).toEqual([
        expect.objectContaining({
          code: 'ZPL_VARIABLE_IN_COMMAND_NAME',
          span: { start: 6, end: 13 },
        }),
      ]);
    });

    test('allow the ^A font selector and placeholders after two-letter names', () => {
      expect(validateZPLTemplate('^XA^A{{f}}N,30,30^FO{{x}},0^FDx^FS^XZ', {}).ok).toBe(true);
    });

    test('treat ~A as an ordinary one-letter name', () => {
      expect(validateZPLTemplate('~A{{x}}', {}).diagnostics).toEqual([
        expect.objectContaining({ code: 'ZPL_VARIABLE_IN_COMMAND_NAME', command: '~A' }),
      ]);
    });
  });

  describe('line breaks in command names', () => {
    test('are read as printers read them, and rejected under a policy', () => {
      const source = '^\nX\r\nA^FO1,\n2^FS^XZ';
      const result = validateZPLTemplate(source, {});

      expect(result.commands.map(({ command }) => command)).toEqual(['^XA', '^FO', '^FS', '^XZ']);
      expect(result.commands[0].span).toEqual({ start: 0, end: 6 });
      expect(result.diagnostics).toEqual([
        expect.objectContaining({
          code: 'ZPL_AMBIGUOUS_COMMAND_NAME',
          command: '^XA',
          span: { start: 0, end: 6 },
        }),
      ]);
      expect(validateZPLTemplate(source).ok).toBe(true);
    });

    test('cannot hide a prefix-changing command', () => {
      const result = validateZPLTemplate('^XA^C\r\nT!^XZ', {
        commands: { allowed: ['^XA', '^C', '^XZ'] },
      });
      expect(codes(result.diagnostics)).toEqual([
        'ZPL_AMBIGUOUS_COMMAND_NAME',
        'ZPL_UNSAFE_PREFIX_COMMAND',
      ]);
    });

    test('lower-case names are rejected under a policy too', () => {
      expect(validateZPLTemplate('^xa^FDa^fs^XZ', {}).diagnostics).toEqual([
        expect.objectContaining({ code: 'ZPL_AMBIGUOUS_COMMAND_NAME', command: '^XA' }),
        expect.objectContaining({ code: 'ZPL_AMBIGUOUS_COMMAND_NAME', command: '^FS' }),
      ]);
    });
  });

  describe('syntax', () => {
    test('reports raw content outside commands', () => {
      const result = validateZPLTemplate('hello^XA^XZ', {});
      expect(result.diagnostics).toEqual([
        expect.objectContaining({ code: 'ZPL_RAW_CONTENT', span: { start: 0, end: 5 } }),
      ]);
    });

    test('allows whitespace between commands', () => {
      expect(validateZPLTemplate('  \n^XA^XZ', {}).ok).toBe(true);
    });

    test('reports malformed commands', () => {
      const result = validateZPLTemplate('^XA^1^XZ~', {});
      expect(result.diagnostics).toEqual([
        expect.objectContaining({ code: 'ZPL_MALFORMED_COMMAND', span: { start: 3, end: 5 } }),
        // Scanning resumes after the marker, so the `1` is stray text.
        expect.objectContaining({ code: 'ZPL_RAW_CONTENT', span: { start: 4, end: 5 } }),
        expect.objectContaining({ code: 'ZPL_MALFORMED_COMMAND', span: { start: 8, end: 9 } }),
      ]);
    });

    test('reports nested and unmatched labels', () => {
      expect(codes(validateZPLTemplate('^XA^XA^XZ', {}).diagnostics)).toEqual(['ZPL_NESTED_LABEL']);
      expect(codes(validateZPLTemplate('^XZ', {}).diagnostics)).toEqual([
        'ZPL_UNMATCHED_LABEL_END',
      ]);
    });

    test('checks the minimum label count', () => {
      expect(validateZPLTemplate('', { labels: { min: 1 } }).diagnostics).toEqual([
        expect.objectContaining({ code: 'ZPL_TOO_FEW_LABELS', span: { start: 0, end: 0 } }),
      ]);
    });

    test('without a policy, only placeholder syntax is checked', () => {
      expect(validateZPLTemplate('hello ^1').ok).toBe(true);
      expect(codes(validateZPLTemplate('^XA^FD{{a.b}}^FS^XZ').diagnostics)).toEqual([
        'ZPL_MALFORMED_PLACEHOLDER',
      ]);
    });
  });
});
