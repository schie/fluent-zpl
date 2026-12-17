import { Units } from '../../src/_types.js';
import { Label } from '../../src/core/label.js';
import { ZPLCompileError, ZPLTemplate } from '../../src/core/template.js';
import type { ZPLParsedCommand, ZPLValidationPolicy } from '../../src/core/validation.js';
import * as api from '../../src/index.js';

describe('ZPLTemplate', () => {
  describe('compile', () => {
    test('is exported from the package entry point', () => {
      expect(api.ZPLTemplate).toBe(ZPLTemplate);
    });

    test('lists unique fields in order of first appearance', () => {
      const tpl = ZPLTemplate.compile('^XA^FO{{x}},{{ y }}^FD{{ab}} {{{raw}}} {{x}}^FS^XZ');
      expect(tpl.fields).toEqual(['x', 'y', 'ab', 'raw']);
      expect(Object.isFrozen(tpl)).toBe(true);
      expect(Object.isFrozen(tpl.fields)).toBe(true);
    });

    test('templates without placeholders render unchanged', () => {
      const src = '^XA\n  ^FO10,10^FDHello_World^FS\n^XZ';
      expect(ZPLTemplate.compile(src).render({})).toBe(src);
    });

    test('accepts the same whitespace around names as the type-level parser', () => {
      const tpl = ZPLTemplate.compile('^XA^FD{{\tname\n}} {{{\r\fraw\v }}}^FS^XZ' as string);
      expect(tpl.fields).toEqual(['name', 'raw']);
      expect(() => ZPLTemplate.compile('^XA^FD{{\u00a0name}}^FS^XZ')).toThrow(
        /Malformed placeholder/,
      );
    });

    test('rejects prefix-changing commands when values are escaped', () => {
      for (const cmd of ['^CT!', '~CT!', '^CC!', '~CC!', '^ct!']) {
        expect(() => ZPLTemplate.compile(`${cmd}^XA^FD{{v}}^FS^XZ`)).toThrow(
          `${cmd.slice(0, 3)} changes a ZPL prefix character, so placeholder values cannot be escaped safely.`,
        );
      }
      expect(ZPLTemplate.compile('^CT!^XA^FD{{{v}}}^FS^XZ').render({ v: 'x' })).toBe(
        '^CT!^XA^FDx^FS^XZ',
      );
      expect(ZPLTemplate.compile('^CT!^XA^FDstatic^FS^XZ').render({})).toBe(
        '^CT!^XA^FDstatic^FS^XZ',
      );
      expect(ZPLTemplate.compile('^CD;^XA^FD{{v}}^FS^XZ').render({ v: 'x' })).toBe(
        '^CD;^XA^FDx^FS^XZ',
      );
    });

    test('rejects placeholders in ^FH parameters', () => {
      const msg = 'Placeholders are not supported in ^FH parameters.';
      expect(() => ZPLTemplate.compile('^XA^FH{{i}}^FD{{v}}^FS^XZ')).toThrow(msg);
      expect(() => ZPLTemplate.compile('^XA^FH{{{i}}}^FDx^FS^XZ')).toThrow(msg);
    });

    test('never mistakes literal private-use text for a placeholder', () => {
      const literal = '\uE0000\uE001';
      expect(ZPLTemplate.compile(`^XA^FD${literal}^FS^XZ`).render({})).toBe(
        `^XA^FD${literal}^FS^XZ`,
      );
      expect(ZPLTemplate.compile(`^XA^FD${literal} {{v}}^FS^XZ`).render({ v: 'x' })).toBe(
        `^XA^FD${literal} x^FS^XZ`,
      );
    });

    test('throws if the source uses every private-use character', () => {
      let all = '';
      for (let code = 0xe000; code <= 0xf8ff; code++) all += String.fromCharCode(code);
      expect(() => ZPLTemplate.compile(`^XA^FD${all}{{v}}^FS^XZ`)).toThrow(
        'Template contains every private-use character; cannot mark placeholders.',
      );
    });

    test('rejects malformed placeholders', () => {
      expect(() => ZPLTemplate.compile('^XA^FD{{ bad name }}^FS^XZ')).toThrow(
        /Malformed placeholder near "\{\{ bad name/,
      );
      expect(() => ZPLTemplate.compile('^XA^FD{{#if x}}^FS^XZ')).toThrow(/Malformed placeholder/);
      expect(() => ZPLTemplate.compile('^XA^FD{{a.b}}^FS^XZ')).toThrow(
        'Malformed placeholder near "{{a.b}}^FS^XZ"',
      );
      expect(() => ZPLTemplate.compile('^XA^FD{{{a.b}}}^FS^XZ')).toThrow(/Malformed placeholder/);
    });

    test('rejects escaped placeholders outside fields and commands', () => {
      expect(() => ZPLTemplate.compile('{{cmd}}^XA^XZ')).toThrow(
        'Placeholder {{cmd}} is outside a ZPL field or command; use {{{cmd}}} to insert raw ZPL.',
      );
    });

    test('allows raw placeholders anywhere', () => {
      const tpl = ZPLTemplate.compile('^XA\n{{{block}}}\n^XZ');
      expect(tpl.render({ block: '^FO1,1^FDx^FS' })).toBe('^XA\n^FO1,1^FDx^FS\n^XZ');
    });
  });

  describe('validation', () => {
    const policy: ZPLValidationPolicy = {
      commands: {
        allowed: ['^XA', '^FO', '^FD', '^FS', '^XZ'],
        validateArguments: true,
      },
      variables: {
        raw: 'forbid',
        commandArguments: 'forbid',
      },
      labels: { min: 1, max: 1 },
    };

    test('validates a compiled template and exposes parsed commands', () => {
      const template = ZPLTemplate.compile('^XA^FO10,20^FD{{name}}^FS^XZ');
      const result = template.validate(policy);

      expect(result.ok).toBe(true);
      expect(result.diagnostics).toEqual([]);
      expect(result.commands.map(({ command }) => command)).toEqual([
        '^XA',
        '^FO',
        '^FD',
        '^FS',
        '^XZ',
      ]);
      expect(result.commands[1]).toMatchObject({
        arguments: ['10', '20'],
        span: { start: 3, end: 11 },
        argumentSpans: [
          { start: 6, end: 8 },
          { start: 9, end: 11 },
        ],
      });
    });

    test('tryCompile returns structured diagnostics for untrusted input', () => {
      const result = ZPLTemplate.tryCompile('^XA^FO{{x}},20^FD{{{raw}}}', policy);

      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('expected validation failure');
      expect(result.diagnostics).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: 'ZPL_UNTERMINATED_FIELD',
            command: '^FD',
          }),
          expect.objectContaining({
            code: 'ZPL_COMMAND_VARIABLE_FORBIDDEN',
            command: '^FO',
            argumentIndex: 0,
            variable: 'x',
            span: { start: 6, end: 11 },
          }),
          expect.objectContaining({
            code: 'ZPL_RAW_VARIABLE_FORBIDDEN',
            command: '^FD',
            variable: 'raw',
          }),
          expect.objectContaining({ code: 'ZPL_UNTERMINATED_LABEL' }),
        ]),
      );
    });

    test('tryCompile succeeds with warnings and retains them', () => {
      const result = ZPLTemplate.tryCompile('^XA^FO10,20^FDx^FS^XZ', {
        commands: {
          allowed: ['XA', 'FO', 'FD', 'FS', 'XZ'],
          validateArguments: true,
          rules: {
            FO: {
              validate: () => [
                { code: 'APP_POSITION_WARNING', severity: 'warning', message: 'Check position.' },
              ],
            },
          },
        },
        labels: { min: 1, max: 1 },
      });

      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('expected compilation success');
      expect(result.template.render({})).toBe('^XA^FO10,20^FDx^FS^XZ');
      expect(result.diagnostics).toEqual([
        expect.objectContaining({ code: 'APP_POSITION_WARNING', severity: 'warning' }),
      ]);
    });

    test('validates command arguments and label count', () => {
      const result = ZPLTemplate.tryCompile('^XA^FO-1,nope^FDx^FS^XZ^XA^XZ', policy);

      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('expected validation failure');
      expect(result.diagnostics).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: 'ZPL_INVALID_ARGUMENT',
            command: '^FO',
            argumentIndex: 0,
          }),
          expect.objectContaining({
            code: 'ZPL_INVALID_ARGUMENT',
            command: '^FO',
            argumentIndex: 1,
          }),
          expect.objectContaining({ code: 'ZPL_TOO_MANY_LABELS' }),
        ]),
      );
    });

    test('rejects allowed commands without an argument schema', () => {
      const result = ZPLTemplate.tryCompile('^XA^ZZ1^XZ', {
        commands: { allowed: ['^XA', '^ZZ', '^XZ'], validateArguments: true },
      });

      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('expected validation failure');
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({ code: 'ZPL_UNRECOGNIZED_COMMAND', command: '^ZZ' }),
      );
    });

    test('rejects commands that change parsing characters', () => {
      for (const command of ['^CC!', '~CT!', '^CD;']) {
        const result = ZPLTemplate.tryCompile(`${command}^XA^XZ`, {
          commands: { allowed: [command.slice(0, 3), '^XA', '^XZ'] },
        });
        expect(result.ok).toBe(false);
        if (result.ok) throw new Error('expected validation failure');
        expect(result.diagnostics).toContainEqual(
          expect.objectContaining({
            code: 'ZPL_UNSAFE_PREFIX_COMMAND',
            command: command.slice(0, 3),
          }),
        );
      }
    });

    test('compile delegates to tryCompile and throws diagnostics', () => {
      let thrown: unknown;
      try {
        ZPLTemplate.compile('^XA^FD{{ bad name }}^FS^XZ');
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(ZPLCompileError);
      expect((thrown as ZPLCompileError).diagnostics).toEqual([
        expect.objectContaining({
          code: 'ZPL_MALFORMED_PLACEHOLDER',
          span: { start: 6, end: 8 },
        }),
      ]);
    });

    test('diagnostic spans use UTF-16 offsets', () => {
      const source = '📦^XA^FD{{{raw}}}^FS^XZ';
      const result = ZPLTemplate.tryCompile(source, {
        variables: { raw: 'forbid' },
      });

      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('expected validation failure');
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({
          code: 'ZPL_RAW_VARIABLE_FORBIDDEN',
          span: { start: 8, end: 17 },
        }),
      );
    });
  });

  describe('argument rules with placeholders', () => {
    const policy: ZPLValidationPolicy = { commands: { validateArguments: true } };

    const compileWith = (source: string, extra: ZPLValidationPolicy = policy) => {
      const result = ZPLTemplate.tryCompile(source, extra);
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
      return result.template;
    };

    test('render enforces rules on the rendered value', () => {
      const tpl = compileWith('^XA^PQ{{n}}^XZ');

      expect(tpl.render({ n: 2 })).toBe('^XA^PQ2^XZ');
      expect(() => tpl.render({ n: '-5' })).toThrow(
        'Argument 0 for ^PQ must be at least 1; got "-5".',
      );
      expect(() => tpl.render({ n: '1.5' })).toThrow('must be an integer');
    });

    test('literal text next to a placeholder is part of the checked value', () => {
      const tpl = compileWith('^XA^FO-{{x}},0^FS^XZ');
      expect(() => tpl.render({ x: 5 })).toThrow(
        'Argument 0 for ^FO must be at least 0; got "-5".',
      );
    });

    test('checks arguments made of several placeholders', () => {
      const tpl = compileWith('^XA^FO{{a}}{{b}},0^FS^XZ');
      expect(tpl.render({ a: 1, b: 2 })).toBe('^XA^FO12,0^FS^XZ');
      expect(() => tpl.render({ a: '', b: '-1' })).toThrow('must be at least 0');
    });

    test('normalizes line breaks like literal arguments', () => {
      const tpl = compileWith('^XA^PQ{{n}}\n^XZ');
      expect(tpl.render({ n: 3 })).toBe('^XA^PQ3\n^XZ');
    });

    test('checks raw placeholders when they are allowed', () => {
      const tpl = compileWith('^XA^PQ{{{n}}}^XZ', {
        commands: { validateArguments: true },
        variables: { raw: 'allow' },
      });
      expect(() => tpl.render({ n: '1^JUF' })).toThrow('must be an integer');
    });

    test('applies field data rules to the rendered field', () => {
      const tpl = compileWith('^XA^FDHi {{name}}^FS^XZ', {
        commands: { validateArguments: true, rules: { '^FD': { arguments: [{ maxLength: 10 }] } } },
      });

      expect(tpl.render({ name: 'Ann' })).toBe('^XA^FDHi Ann^FS^XZ');
      expect(() => tpl.render({ name: 'Bartholomew' })).toThrow(
        'Argument 0 for ^FD must be at most 10 characters; got "Hi Bartholomew".',
      );
    });

    test('missing values render empty when strict is false', () => {
      const optional = ZPLTemplate.tryCompile('^XA^LH{{x}},0^XZ', policy, { strict: false });
      if (!optional.ok) throw new Error('expected compilation success');
      expect(optional.template.render({})).toBe('^XA^LH,0^XZ');

      // The whole rendered command is checked, so a missing value can leave too few arguments.
      const counted = ZPLTemplate.tryCompile('^XA^PQ{{n}}^XZ', policy, { strict: false });
      if (!counted.ok) throw new Error('expected compilation success');
      expect(() => counted.template.render({})).toThrow(
        '^PQ requires at least 1 argument(s); got 0.',
      );

      const required = ZPLTemplate.tryCompile(
        '^XA^ZQ{{n}}^XZ',
        {
          commands: { validateArguments: true, rules: { ZQ: { arguments: [{ required: true }] } } },
        },
        { strict: false },
      );
      if (!required.ok) throw new Error('expected compilation success');
      expect(() => required.template.render({})).toThrow('Argument 0 for ^ZQ is required; got "".');
    });

    test('reads each value once, so getters cannot change what was checked', () => {
      const tpl = compileWith('^XA^PQ{{n}}^FO{{n}},0^FS^XZ', {
        commands: {
          validateArguments: true,
          rules: { PQ: { arguments: [{ type: 'integer', min: 1, max: 10 }] } },
        },
      });
      let reads = 0;
      const data = {
        get n() {
          reads++;
          return reads === 1 ? 100 : 1;
        },
      };

      expect(() => tpl.render(data)).toThrow('must be at most 10; got "100".');
      expect(reads).toBe(1);
      reads = 0;
      expect(tpl.check(data).invalid).toEqual([
        { name: 'n', reason: 'Argument 0 for ^PQ must be at most 10; got "100".' },
      ]);
      expect(reads).toBe(1);
    });

    test('a variable that fails in two arguments is reported once', () => {
      const tpl = compileWith('^XA^FO{{x}},{{x}}^FS^XZ');
      expect(tpl.check({ x: '-1' }).invalid).toEqual([
        { name: 'x', reason: 'Argument 0 for ^FO must be at least 0; got "-1".' },
      ]);
    });

    test('raw values that add arguments are counted', () => {
      const tpl = compileWith('^XA^PQ{{{n}}}^XZ', {
        commands: { validateArguments: true },
        variables: { raw: 'allow' },
      });
      expect(() => tpl.render({ n: '1,0,0,N,X' })).toThrow(
        '^PQ accepts at most 4 argument(s); got 5.',
      );
    });

    test('check reports rule failures without rendering', () => {
      const tpl = compileWith('^XA^FO{{x}},{{y}}^FS^PQ{{n}}^XZ');

      expect(tpl.check({ x: 1, y: 2, n: 1 })).toEqual({ ok: true, missing: [], invalid: [] });
      expect(tpl.check({ x: '-1', y: 2, n: 0 })).toEqual({
        ok: false,
        missing: [],
        invalid: [
          { name: 'x', reason: 'Argument 0 for ^FO must be at least 0; got "-1".' },
          { name: 'n', reason: 'Argument 0 for ^PQ must be at least 1; got "0".' },
        ],
      });
    });

    test('check includes literal text in the checked value', () => {
      const tpl = compileWith('^XA^FO-{{x}},0^FS^XZ');
      expect(tpl.check({ x: 5 }).invalid).toEqual([
        { name: 'x', reason: 'Argument 0 for ^FO must be at least 0; got "-5".' },
      ]);
    });

    test('check reports missing and unrenderable values before rule failures', () => {
      const tpl = compileWith('^XA^PQ{{n}}^FO{{x}},0^FS^XZ');

      expect(tpl.check({ x: 'abc' })).toEqual({
        ok: false,
        missing: ['n'],
        invalid: [{ name: 'x', reason: 'must be numeric in ^FO parameters; got "abc"' }],
      });
    });

    test('commands with raw placeholders are counted after expansion', () => {
      const tpl = compileWith('^XA^FO{{{xy}}}^FDx^FS^XZ', {
        commands: { validateArguments: true },
        variables: { raw: 'allow' },
      });
      expect(tpl.render({ xy: '1,2' })).toBe('^XA^FO1,2^FDx^FS^XZ');
      expect(() => tpl.render({ xy: '1' })).toThrow('^FO requires at least 2 argument(s); got 1.');
      expect(() => tpl.render({ xy: '1,-2' })).toThrow(
        'Argument 1 for ^FO must be at least 0; got "-2".',
      );
    });

    describe('field values are checked as printed', () => {
      const maxLength = (n: number): ZPLValidationPolicy => ({
        commands: { validateArguments: true, rules: { '^FD': { arguments: [{ maxLength: n }] } } },
      });

      test('with the field ^FH indicator', () => {
        const tpl = compileWith('^XA^FH#^FD{{v}}^FS^XZ', maxLength(2));
        expect(tpl.render({ v: 'ab' })).toBe('^XA^FH#^FDab^FS^XZ');
        expect(tpl.check({ v: '^' }).invalid).toEqual([
          { name: 'v', reason: 'Argument 0 for ^FD must be at most 2 characters; got "#5E".' },
        ]);
        expect(() => tpl.render({ v: '#' })).toThrow('got "#23"');
      });

      test('with literal underscores escaped when ^FH is added', () => {
        const tpl = compileWith('^XA^FDa_{{v}}^FS^XZ', maxLength(5));
        expect(tpl.render({ v: 'b' })).toBe('^XA^FDa_b^FS^XZ');
        expect(() => tpl.render({ v: '^' })).toThrow(
          'Argument 0 for ^FD must be at most 5 characters; got "a_5F_5E".',
        );
      });

      test('with raw values inserted as they are', () => {
        const tpl = compileWith('^XA^FD{{{r}}}{{v}}^FS^XZ', {
          ...maxLength(5),
          variables: { raw: 'allow' },
        });
        expect(() => tpl.render({ r: '_x_', v: '~' })).toThrow('got "_x__7E"');
      });
    });

    describe('when the allowlist excludes ^FH', () => {
      const allowed = ['^XA', '^FD', '^FS', '^XZ'];

      test('values that need an added ^FH are rejected', () => {
        const tpl = compileWith('^XA^FDa{{v}}^FS^XZ', { commands: { allowed } });
        const reason =
          'contains ^ or ~, which needs an added ^FH, but the validation policy does not allow a bare ^FH';

        expect(tpl.render({ v: 'ok' })).toBe('^XA^FDaok^FS^XZ');
        expect(() => tpl.render({ v: '^' })).toThrow(`Value for {{v}} ${reason}.`);
        expect(tpl.check({ v: '~' })).toEqual({
          ok: false,
          missing: [],
          invalid: [{ name: 'v', reason }],
        });
      });

      test('values are rejected when the ^FH rule rejects a bare ^FH', () => {
        const tpl = compileWith('^XA^FD{{v}}^FS^XZ', {
          commands: {
            validateArguments: true,
            rules: { FH: { arguments: [{ required: true, values: ['#'] }] } },
          },
        });
        expect(tpl.render({ v: 'ok' })).toBe('^XA^FDok^FS^XZ');
        expect(() => tpl.render({ v: '^' })).toThrow('does not allow a bare ^FH');
        expect(tpl.check({ v: '^' }).ok).toBe(false);
      });

      test('values are allowed once ^FH is allowed', () => {
        const tpl = compileWith('^XA^FD{{v}}^FS^XZ', { commands: { allowed: [...allowed, 'FH'] } });
        expect(tpl.render({ v: '^' })).toBe('^XA^FH^FD_5E^FS^XZ');
        expect(tpl.check({ v: '^' }).ok).toBe(true);
      });
    });

    describe('validate callbacks', () => {
      const maxCopies = (command: ZPLParsedCommand) =>
        Number(command.arguments[0]) > 10
          ? [{ code: 'APP_MAX_COPIES', message: 'At most 10 copies.', argumentIndex: 0 }]
          : [];

      test('run with values substituted, not on the template text', () => {
        const seen: string[] = [];
        const result = ZPLTemplate.tryCompile('^XA^PQ{{n}}^XZ', {
          commands: {
            validateArguments: true,
            rules: {
              PQ: {
                validate: (command) => {
                  seen.push(command.params);
                  return maxCopies(command);
                },
              },
            },
          },
        });
        if (!result.ok) throw new Error('expected compilation success');
        expect(seen).toEqual([]);

        expect(result.template.render({ n: 5 })).toBe('^XA^PQ5^XZ');
        expect(() => result.template.render({ n: 100 })).toThrow('At most 10 copies; got "100".');
        expect(result.template.check({ n: 100 }).invalid).toEqual([
          { name: 'n', reason: 'At most 10 copies; got "100".' },
        ]);
        expect(seen).toEqual(['5', '100', '100']);
      });

      test('ignore warnings at render time', () => {
        const tpl = compileWith('^XA^PQ{{n}}^XZ', {
          commands: {
            validateArguments: true,
            rules: { PQ: { validate: () => [{ code: 'W', message: 'w', severity: 'warning' }] } },
          },
        });
        expect(tpl.render({ n: 1 })).toBe('^XA^PQ1^XZ');
      });

      test.each([
        ['without an argument index', undefined, ['x', 'y'], 'Bad position.'],
        ['for an argument with no variable', 0, ['y'], 'Bad position; got "5".'],
        ['for an argument that does not exist', 5, ['y'], 'Bad position; got "".'],
      ])('blame every variable in the command %s', (_label, argumentIndex, names, reason) => {
        const source =
          argumentIndex === undefined ? '^XA^FO{{x}},{{y}}^FS^XZ' : '^XA^FO5,{{y}}^FS^XZ';
        const tpl = compileWith(source, {
          commands: {
            validateArguments: true,
            rules: {
              FO: { validate: () => [{ code: 'APP', message: 'Bad position.', argumentIndex }] },
            },
          },
        });
        expect(tpl.check({ x: 1, y: 2 }).invalid).toEqual(names.map((name) => ({ name, reason })));
      });
    });

    describe('^A font values', () => {
      const fontPolicy: ZPLValidationPolicy = {
        commands: { allowed: ['^XA', '^A', '^FD', '^FS', '^XZ'] },
      };
      const reason = 'The values would turn ^A into ^A@, a different command. Write ^A@ to use it.';

      test('may not turn ^A into ^A@, even without argument rules', () => {
        const tpl = compileWith('^XA^A{{font}}@N,30,30,R:FONT.TTF^FDx^FS^XZ', fontPolicy);

        expect(tpl.render({ font: '0' })).toBe('^XA^A0@N,30,30,R:FONT.TTF^FDx^FS^XZ');
        expect(() => tpl.render({ font: '' })).toThrow(reason);
        expect(tpl.check({ font: '' }).invalid).toEqual([{ name: 'font', reason }]);
      });

      test('blame only the values up to the @, through line breaks', () => {
        const tpl = compileWith('^XA^A\n{{a}}{{b}}@N,{{h}},30^FDx^FS^XZ', {
          commands: { validateArguments: true },
        });

        expect(tpl.render({ a: '', b: '0', h: 30 })).toBe('^XA^A\n0@N,30,30^FDx^FS^XZ');
        expect(tpl.check({ a: '', b: '', h: 30 }).invalid).toEqual([
          { name: 'a', reason },
          { name: 'b', reason },
        ]);
      });

      test('are checked only after the name', () => {
        const tpl = compileWith('^XA^A0N,{{{h}}},30^FDx^FS^XZ', {
          ...fontPolicy,
          variables: { raw: 'allow' },
        });
        expect(tpl.render({ h: '@' })).toBe('^XA^A0N,@,30^FDx^FS^XZ');
      });
    });

    test('templates compiled without a policy have no argument rules', () => {
      expect(ZPLTemplate.compile('^XA^PQ{{n}}^XZ').render({ n: '-5' })).toBe('^XA^PQ-5^XZ');
    });
  });

  describe('compile diagnostics', () => {
    const diagnosticsFor = (source: string, policy?: ZPLValidationPolicy) => {
      const result = ZPLTemplate.tryCompile(source, policy);
      if (result.ok) throw new Error('expected compilation failure');
      return result.diagnostics;
    };

    test('point at a spaced placeholder outside a field', () => {
      const source = '^XA^FO10,10^FDok^FS {{ x }}^XZ';
      const start = source.indexOf('{{ x }}');

      expect(diagnosticsFor(source)).toEqual([
        expect.objectContaining({
          code: 'ZPL_VARIABLE_CONTEXT',
          variable: 'x',
          span: { start, end: start + 7 },
        }),
      ]);
    });

    test('point at the failing use of a variable, not the first one', () => {
      const source = '^XA^FD{{x}}^FS {{x}}^XZ';
      const start = source.lastIndexOf('{{x}}');

      expect(diagnosticsFor(source)[0].span).toEqual({ start, end: start + 5 });
    });

    test('point at a placeholder in ^FH parameters', () => {
      expect(diagnosticsFor('^XA^FH{{{i}}}^FD{{x}}^FS^XZ')).toEqual([
        expect.objectContaining({
          code: 'ZPL_VARIABLE_CONTEXT',
          command: '^FH',
          variable: 'i',
          span: { start: 6, end: 13 },
        }),
      ]);
    });

    test('point at a prefix-changing command after text that changes length in upper case', () => {
      const source = '^XA^FDß^FS~ct!^FD{{x}}^FS^XZ';
      expect(diagnosticsFor(source)[0].span).toEqual({ start: 10, end: 13 });
    });

    test('see a prefix-changing command split by a line break', () => {
      expect(diagnosticsFor('^XA^C\r\nT!^FD{{x}}^FS^XZ')).toEqual([
        expect.objectContaining({
          code: 'ZPL_UNSAFE_PREFIX_COMMAND',
          message: expect.stringMatching(/^\^CT changes a ZPL prefix character/),
          span: { start: 3, end: 8 },
        }),
      ]);
    });

    test('reject command names that compilation would read differently under a policy', () => {
      // Printers read ^F + line break + H# as ^FH#; compilation would not see the ^FH.
      expect(
        diagnosticsFor('^XA^F\nH#^FD{{v}}^FS^XZ', {
          commands: {
            validateArguments: true,
            rules: { FD: { arguments: [{ pattern: /^#5E$/ }] } },
          },
        }),
      ).toEqual([
        expect.objectContaining({
          code: 'ZPL_AMBIGUOUS_COMMAND_NAME',
          command: '^FH',
          span: { start: 3, end: 7 },
        }),
      ]);
    });

    test('reject a prefix-changing command hidden in field data', () => {
      // Printers run ^CT here even though it sits between ^FD and ^FS.
      expect(diagnosticsFor('^XA^FD^CT!^FS^FD{{x}}^FS^XZ')).toEqual([
        expect.objectContaining({ code: 'ZPL_UNSAFE_PREFIX_COMMAND', span: { start: 6, end: 9 } }),
      ]);
    });

    test('point at a prefix-changing command', () => {
      expect(diagnosticsFor('^XA~ct!^FD{{x}}^FS^XZ')).toEqual([
        expect.objectContaining({
          code: 'ZPL_UNSAFE_PREFIX_COMMAND',
          command: '~CT',
          span: { start: 3, end: 6 },
        }),
      ]);
    });

    test('report unexpected failures over the whole source', () => {
      let privateUse = '';
      for (let code = 0xe000; code <= 0xf8ff; code++) privateUse += String.fromCharCode(code);
      const source = `^XA^FD${privateUse}{{x}}^FS^XZ`;

      expect(diagnosticsFor(source)).toEqual([
        expect.objectContaining({
          code: 'ZPL_COMPILE_ERROR',
          message: 'Template contains every private-use character; cannot mark placeholders.',
          span: { start: 0, end: source.length },
        }),
      ]);
    });

    test('keep validation warnings when compilation fails', () => {
      const diagnostics = diagnosticsFor('{{x}}^XA^FO10,20^FS^XZ', {
        commands: {
          validateArguments: true,
          rules: {
            FO: {
              validate: () => [{ code: 'APP_WARN', severity: 'warning', message: 'Check.' }],
            },
          },
        },
      });

      expect(codes(diagnostics)).toEqual(['APP_WARN', 'ZPL_VARIABLE_CONTEXT']);
    });

    test('ZPLCompileError has a fallback message without diagnostics', () => {
      expect(new ZPLCompileError([]).message).toBe('ZPL template compilation failed.');
    });

    const codes = (diagnostics: readonly { code: string }[]) => diagnostics.map((d) => d.code);
  });

  describe('field data', () => {
    test('inserts plain values without adding ^FH', () => {
      const tpl = ZPLTemplate.compile('^XA^FO50,50^FDHi {{customerName}}_!^FS^XZ');
      expect(tpl.render({ customerName: 'Ada_L' })).toBe('^XA^FO50,50^FDHi Ada_L_!^FS^XZ');
    });

    test('hex-escapes ^ and ~ and adds ^FH, escaping literal underscores', () => {
      const tpl = ZPLTemplate.compile('^XA^FO50,50^FDA_{{v}}^FS^XZ');
      expect(tpl.render({ v: 'x^FS~JA_y' })).toBe('^XA^FO50,50^FH^FDA_5Fx_5EFS_7EJA_5Fy^FS^XZ');
    });

    test('uses an existing ^FH indicator and leaves literal text alone', () => {
      const tpl = ZPLTemplate.compile('^XA^FO1,1^FH\\^FD\\7E {{v}}^FS^FO2,2^FH^FD{{v}}^FS^XZ');
      expect(tpl.render({ v: 'a\\b^_' })).toBe(
        '^XA^FO1,1^FH\\^FD\\7E a\\5Cb\\5E_^FS^FO2,2^FH^FDa\\b_5E_5F^FS^XZ',
      );
    });

    test('keeps a space ^FH indicator and ignores CR/LF after ^FH', () => {
      expect(ZPLTemplate.compile('^XA^FH ^FD{{v}}^FS^XZ').render({ v: 'a ^' })).toBe(
        '^XA^FH ^FDa 20 5E^FS^XZ',
      );
      expect(ZPLTemplate.compile('^XA^FH\r\n^FD{{v}}^FS^XZ').render({ v: '^' })).toBe(
        '^XA^FH\r\n^FD_5E^FS^XZ',
      );
    });

    test('^FH from a previous field does not carry over', () => {
      const tpl = ZPLTemplate.compile('^XA^FH^FDa^FS^FD{{v}}^FS^XZ');
      expect(tpl.render({ v: 'b' })).toBe('^XA^FH^FDa^FS^FDb^FS^XZ');
    });

    test('^FH before ^XA does not carry into the format', () => {
      const tpl = ZPLTemplate.compile('^FH^XA^FD{{v}}^FS^XZ');
      expect(tpl.render({ v: 'b_' })).toBe('^FH^XA^FDb_^FS^XZ');
    });

    test('handles a field at the very start of the template', () => {
      expect(ZPLTemplate.compile('^FD{{v}}^FS').render({ v: '^' })).toBe('^FH^FD_5E^FS');
    });

    test('skips ~ commands when looking for a field ^FH', () => {
      const tpl = ZPLTemplate.compile('^XA^FH~SD15^FD{{v}}^FS^XZ');
      expect(tpl.render({ v: '^' })).toBe('^XA^FH~SD15^FD_5E^FS^XZ');
    });

    test('raw placeholders in fields are inserted verbatim, even when ^FH is added', () => {
      const tpl = ZPLTemplate.compile('^XA^FD{{{r}}}{{v}}^FS^XZ');
      expect(tpl.render({ r: '_7E', v: '^' })).toBe('^XA^FH^FD_7E_5E^FS^XZ');
    });

    test('escapes ^FV variable field data', () => {
      const tpl = ZPLTemplate.compile('^XA^FO1,1^FV{{v}}^FS^XZ');
      expect(tpl.render({ v: 'a~b' })).toBe('^XA^FO1,1^FH^FVa_7Eb^FS^XZ');
    });

    test('stringifies numbers, booleans and bigints', () => {
      const tpl = ZPLTemplate.compile('^XA^FD{{n}} {{b}} {{g}}^FS^XZ');
      expect(tpl.render({ n: 1.5, b: false, g: 10n })).toBe('^XA^FD1.5 false 10^FS^XZ');
    });
  });

  describe('command parameters', () => {
    test('accepts numbers and numeric strings', () => {
      const tpl = ZPLTemplate.compile('^XA~TA{{t}}^FO{{x}},{{y}}^PQ{{q}}^XZ');
      expect(tpl.render({ t: -5, x: '10', y: 20.5, q: 3 })).toBe('^XA~TA-5^FO10,20.5^PQ3^XZ');
    });

    test('rejects non-numeric values', () => {
      const tpl = ZPLTemplate.compile('^XA^FO{{x}},0^XZ');
      expect(() => tpl.render({ x: '10^FS' })).toThrow(
        'Placeholder {{x}} in ^FO parameters must be numeric; got "10^FS". Use {{{x}}} to insert it unchecked.',
      );
      expect(() => tpl.render({ x: Number.NaN })).toThrow(/must be numeric; got "NaN"/);
      expect(() => tpl.render({ x: '' })).not.toThrow();
    });

    test('numeric check matches -?digits, -?digits.digits and -?.digits only', () => {
      const tpl = ZPLTemplate.compile('^XA^PQ{{q}}^XZ' as string);
      for (const ok of ['0', '42', '-5', '1.5', '-1.5', '.5', '-.5']) {
        expect(tpl.render({ q: ok })).toBe(`^XA^PQ${ok}^XZ`);
      }
      for (const bad of ['-', '.', '1.', '1.2.3', '1e5', '+1', ' 1', '1a', '--1']) {
        expect(tpl.check({ q: bad }).ok).toBe(false);
      }
    });

    test('numeric check stays linear on long digit runs', () => {
      const tpl = ZPLTemplate.compile('^XA^PQ{{q}}^XZ' as string);
      const start = performance.now();
      expect(tpl.check({ q: '9'.repeat(200_000) + 'x' }).ok).toBe(false);
      expect(tpl.check({ q: '9'.repeat(200_000) + '.' }).ok).toBe(false);
      expect(performance.now() - start).toBeLessThan(500);
    });

    test('raw placeholders skip validation', () => {
      const tpl = ZPLTemplate.compile('^XA^FO10,10^A{{{font}}}N,30,30^FDx^FS^XZ');
      expect(tpl.render({ font: '0' })).toBe('^XA^FO10,10^A0N,30,30^FDx^FS^XZ');
    });
  });

  describe('missing and invalid values', () => {
    test('strict mode throws for missing, null, and inherited values', () => {
      // Runtime checks for untyped input, so bypass the inferred data type.
      const tpl = ZPLTemplate.compile('^XA^FD{{a}}^FS^XZ' as string);
      expect(() => tpl.render({})).toThrow('Missing value for {{a}}');
      expect(() => tpl.render({ a: null })).toThrow('Missing value for {{a}}');
      expect(() => tpl.render({ a: undefined })).toThrow('Missing value for {{a}}');
      const ctor = ZPLTemplate.compile('^XA^FD{{constructor}}^FS^XZ' as string);
      expect(() => ctor.render({})).toThrow('Missing value for {{constructor}}');
    });

    test('non-strict mode renders missing values as empty', () => {
      const tpl = ZPLTemplate.compile('^XA^FO{{x}},5^FD[{{v}}]^FS^XZ', { strict: false });
      expect(tpl.render({})).toBe('^XA^FO,5^FD[]^FS^XZ');
    });

    test('rejects object values', () => {
      const tpl = ZPLTemplate.compile('^XA^FD{{v}}^FS^XZ' as string);
      expect(() => tpl.render({ v: { a: 1 } })).toThrow(
        'Value for {{v}} must be a string, number, boolean, or bigint; got object',
      );
    });
  });

  describe('toLabel', () => {
    test('returns a fluent Label with default options', () => {
      const tpl = ZPLTemplate.compile('^XA^FO10,10^FD{{v}}^FS^XZ');
      const label = tpl.toLabel({ v: 'Hi' });
      expect(label).toBeInstanceOf(Label);
      expect(label.cfg).toEqual({ dpi: 203, units: Units.Dot });
      expect(label.text({ at: { x: 1, y: 1 }, text: 'More' }).toZPL()).toBe(
        '^XA^FO10,10^FDHi^FS^FO1,1^AAN,28,28^FDMore^FS^XZ',
      );
    });

    test('passes dpi and units through', () => {
      const tpl = ZPLTemplate.compile('^XA^XZ', { dpi: 300, units: Units.Millimeter });
      expect(tpl.toLabel({}).cfg).toEqual({ dpi: 300, units: Units.Millimeter });
    });
  });
});
