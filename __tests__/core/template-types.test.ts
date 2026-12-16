import { Label } from '../../src/core/label.js';
import { generateDataType } from '../../src/core/template-codegen.js';
import type {
  DataForFields,
  TemplateData,
  TemplateDataFor,
  TemplateFields,
  TemplateValue,
} from '../../src/core/template.js';
import { ZPLTemplate } from '../../src/core/template.js';
import { variable } from '../../src/core/variable.js';
import * as api from '../../src/index.js';

// Compile-time assertions: ts-jest type-checks this file, so a wrong type fails the suite.
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const assertType = <T extends true>(): T => true as T;

describe('template types', () => {
  test('TemplateFields extracts escaped, raw and spaced placeholders', () => {
    assertType<
      Equal<
        TemplateFields<'^FO{{x}},1^FD{{ customerName }}{{{raw}}}^FS'>,
        'x' | 'customerName' | 'raw'
      >
    >();
    assertType<Equal<TemplateFields<'^XA^XZ'>, never>>();
    assertType<Equal<TemplateFields<'^FD{{\tname\n}}{{{\r raw \v}}}^FS'>, 'name' | 'raw'>>();
    expect(true).toBe(true);
  });

  test('DataForFields builds a flat data type', () => {
    type D = DataForFields<'customerName' | 'qty'>;
    const ok: D = { customerName: 'A', qty: 1 };
    // @ts-expect-error -- qty is required
    const missing: D = { customerName: 'A' };
    // @ts-expect-error -- objects are not template values
    const wrong: D = { customerName: { first: 'A' }, qty: 1 };
    assertType<Equal<DataForFields<never>, TemplateData>>();
    expect([ok, missing, wrong]).toHaveLength(3);
  });

  test('TemplateDataFor falls back to TemplateData for non-literal strings', () => {
    assertType<Equal<TemplateDataFor<string>, TemplateData>>();
    assertType<Equal<TemplateDataFor<'^FD{{a}}^FS'>, { a: TemplateValue }>>();
    expect(true).toBe(true);
  });

  test('compile() infers render data from a literal template', () => {
    const tpl = ZPLTemplate.compile('^XA^FO{{x}},10^FD{{orderId}}^FS^XZ');
    expect(tpl.render({ x: 5, orderId: 'A' })).toBe('^XA^FO5,10^FDA^FS^XZ');
    // @ts-expect-error -- orderId is missing
    expect(() => tpl.render({ x: 5 })).toThrow('Missing value for {{orderId}}');

    const dynamic: string = '^XA^FD{{a}}^FS^XZ';
    const loose = ZPLTemplate.compile(dynamic);
    expect(() => loose.render({ anything: 1 })).toThrow('Missing value for {{a}}');
  });

  test('strict: false makes every field optional', () => {
    const loose = ZPLTemplate.compile('^XA^FD{{a}}{{b}}^FS^XZ', { strict: false });
    assertType<
      Equal<Parameters<typeof loose.render>[0], Partial<{ a: TemplateValue; b: TemplateValue }>>
    >();
    expect(loose.render({ a: 'x' })).toBe('^XA^FDx^FS^XZ');
    const strict = ZPLTemplate.compile('^XA^FD{{a}}{{b}}^FS^XZ', { strict: true });
    // @ts-expect-error -- b is required in strict mode
    expect(() => strict.render({ a: 'x' })).toThrow('Missing value for {{b}}');
  });

  test('fromJSON() accepts a data type parameter', () => {
    interface ShippingData {
      customerName: TemplateValue;
    }
    const doc = Label.create({ w: 100, h: 100 })
      .text({ at: { x: 0, y: 0 }, text: variable('customerName') })
      .toJSON();
    const tpl = ZPLTemplate.fromJSON<ShippingData>(doc);
    expect(tpl.render({ customerName: 'Bob' })).toContain('^FDBob^FS');
    // @ts-expect-error -- wrong shape for ShippingData
    expect(() => tpl.render({ name: 'Bob' })).toThrow();
  });
});

describe('ZPLTemplate.check', () => {
  const tpl = ZPLTemplate.compile('^XA^FO{{x}},{{{y}}}^FD{{ab}} {{c}}^FS^FD{{c}}^FS^XZ');
  const succeeds = (data: unknown) => {
    try {
      tpl.render(data as never);
      return true;
    } catch {
      return false;
    }
  };

  test('reports ok for valid data', () => {
    const data = { x: '10', y: 'raw', ab: 'v', c: 0 };
    expect(tpl.check(data)).toEqual({ ok: true, missing: [], invalid: [] });
    expect(succeeds(data)).toBe(true);
  });

  test('collects missing and invalid names without throwing', () => {
    const data = { x: 'ten', ab: { deep: 1 } };
    expect(tpl.check(data)).toEqual({
      ok: false,
      missing: ['y', 'c'],
      invalid: [
        { name: 'x', reason: 'must be numeric in ^FO parameters; got "ten"' },
        { name: 'ab', reason: 'must be a string, number, boolean, or bigint; got object' },
      ],
    });
    expect(succeeds(data)).toBe(false);
  });

  test('handles non-object input', () => {
    expect(tpl.check(null).missing).toEqual(['x', 'y', 'ab', 'c']);
    expect(tpl.check('nope').ok).toBe(false);
  });

  test('ok matches render() across cases', () => {
    const cases: unknown[] = [
      {},
      { x: 1, y: 1, ab: 1, c: 1 },
      { x: '', y: 1, ab: 1, c: 1 },
      { x: 1, y: { o: 1 }, ab: 1, c: 1 },
      { x: 1, y: 1, ab: 1, c: null },
    ];
    for (const data of cases) expect(tpl.check(data).ok).toBe(succeeds(data));
  });

  test('non-strict templates never report missing', () => {
    const loose = ZPLTemplate.compile('^XA^FD{{a}}^FS^XZ', { strict: false });
    expect(loose.check({})).toEqual({ ok: true, missing: [], invalid: [] });
  });
});

describe('generateDataType', () => {
  test('is exported from the package entry point', () => {
    expect(api.generateDataType).toBe(generateDataType);
  });

  test('generates an interface from a template JSON document', () => {
    const doc = Label.create({ w: 100, h: 100 })
      .text({ at: { x: 0, y: 0 }, text: variable('customerName', 'Jane') })
      .text({ at: { x: 0, y: 0 }, text: variable('order_id') })
      .text({ at: { x: 0, y: 0 }, text: variable('customerName') })
      .toJSON();
    expect(generateDataType(doc, 'ShippingLabelData')).toBe(
      [
        "import type { TemplateValue } from '@schie/fluent-zpl';",
        '',
        'export interface ShippingLabelData {',
        '  customerName: TemplateValue;',
        '  order_id: TemplateValue;',
        '}',
        '',
      ].join('\n'),
    );
  });

  test('reads document fields from its zpl, not just its variables list', () => {
    const doc = Label.parse('^XA^FD{{sku}}^FS^XZ').toJSON();
    expect(generateDataType({ ...doc, variables: [] }, 'D')).toContain('  sku: TemplateValue;');
  });

  test('accepts a compiled template or a name list, quoting non-identifier keys', () => {
    const tpl = ZPLTemplate.compile('^XA^FD{{sku}}{{2d}}^FS^XZ');
    expect(generateDataType(tpl, 'Data')).toContain(
      '  sku: TemplateValue;\n  "2d": TemplateValue;\n}',
    );
    expect(generateDataType(['a', 'a'], 'D')).toContain('{\n  a: TemplateValue;\n}');
    expect(generateDataType([], 'Empty')).toContain('export interface Empty {}');
  });

  test('allows contextual keywords that are valid interface names', () => {
    expect(generateDataType([], 'type')).toContain('export interface type {}');
  });

  test('rejects bad interface and variable names', () => {
    expect(() => generateDataType([], 'not valid')).toThrow('Invalid interface name "not valid"');
    for (const reserved of ['class', 'string', 'await', 'TemplateValue']) {
      expect(() => generateDataType([], reserved)).toThrow(`Invalid interface name "${reserved}"`);
    }
    expect(() => generateDataType(['a.b'], 'D')).toThrow('Malformed variable name "a.b"');
  });
});
