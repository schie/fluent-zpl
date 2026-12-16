import { Units } from '../../src/_types.js';
import { Label } from '../../src/core/label.js';
import { ZPLTemplate } from '../../src/core/template.js';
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
