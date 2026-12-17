import { Barcode, RFIDBank, Units } from '../../src/_types.js';
import { Label } from '../../src/core/label.js';
import { ZPLProgram } from '../../src/core/program.js';
import { ZPLTemplate } from '../../src/core/template.js';
import { hasVariables, variable } from '../../src/core/variable.js';
import * as api from '../../src/index.js';

const base = () => Label.create({ w: 400, h: 300 });
const HEAD = '^XA^PW400^LL300';

describe('variable()', () => {
  test('is exported from the package entry point', () => {
    expect(api.variable).toBe(variable);
  });

  test('returns an opaque marker string', () => {
    const v = variable('customerName', 'Jane');
    expect(typeof v).toBe('string');
    expect(hasVariables(v)).toBe(true);
    expect(hasVariables('plain')).toBe(false);
    expect(v).not.toContain('^');
    expect(v).not.toContain('~');
  });

  test('rejects malformed names, including dotted ones', () => {
    expect(() => variable('a.b')).toThrow('Malformed variable name "a.b"');
    expect(() => variable('has space')).toThrow(/Malformed variable name/);
    expect(() => variable('')).toThrow(/Malformed variable name/);
  });
});

describe('Label with variables', () => {
  const lbl = base()
    .text({ at: { x: 10, y: 10 }, text: variable('customerName', 'Jane Doe') })
    .barcode({
      at: { x: 10, y: 60 },
      type: Barcode.Code128,
      data: variable('orderId', 'A-1001'),
    });

  test('toZPL() prints samples', () => {
    expect(lbl.toZPL()).toBe(
      `${HEAD}^FO10,10^AAN,28,28^FDJane Doe^FS` + '^FO10,60^BY2,3,100^BCN,100,Y,N,N^FDA-1001^FS^XZ',
    );
  });

  test('toZPL(data) overrides samples per variable', () => {
    const out = lbl.toZPL({ customerName: 'Bob', orderId: null });
    expect(out).toContain('^FDBob^FS');
    expect(out).toContain('^FDA-1001^FS');
  });

  test('escapes data the same way as ZPLTemplate.render', () => {
    const data = { customerName: 'Evil^FS~JA', orderId: 'X_1' };
    const out = lbl.toZPL(data);
    expect(out).toContain('^FH^FDEvil_5EFS_7EJA^FS');
    expect(out).toContain('^FDX_1^FS');
    expect(out).toBe(lbl.toTemplate().render(data));
  });

  test('toJSON().zpl writes {{path}} without samples', () => {
    expect(lbl.toJSON().zpl).toBe(
      `${HEAD}^FO10,10^AAN,28,28^FD{{customerName}}^FS` +
        '^FO10,60^BY2,3,100^BCN,100,Y,N,N^FD{{orderId}}^FS^XZ',
    );
  });

  test('toTemplate() compiles with the label dpi/units', () => {
    const mmLabel = Label.create({ w: 50, h: 30, dpi: 300, units: Units.Millimeter }).text({
      at: { x: 1, y: 1 },
      text: variable('v'),
    });
    const tpl = mmLabel.toTemplate();
    expect(tpl).toBeInstanceOf(ZPLTemplate);
    expect(tpl.fields).toEqual(['v']);
    expect(() => tpl.render({})).toThrow('Missing value for {{v}}');
    expect(tpl.toLabel({ v: 'x' }).cfg).toEqual({ dpi: 300, units: Units.Millimeter });
  });

  test('throws when a prefix-changing command would defeat escaping', () => {
    const changed = Label.parse('^XA^CT!^XZ').text({
      at: { x: 0, y: 0 },
      text: variable('v', 'x'),
    });
    expect(() => changed.toZPL()).toThrow('^CT changes a ZPL prefix character');
  });

  test.each([
    ['split by a line break', '^C\r\nT!', '^CT'],
    ['split after the prefix', '~\nct!', '~ct'],
    ['hidden in field data', '^FD^CC!^FS', '^CC'],
  ])('throws for a prefix-changing command %s', (_, zpl, name) => {
    const changed = Label.parse(`^XA${zpl}^XZ`).text({
      at: { x: 0, y: 0 },
      text: variable('v', 'x'),
    });
    expect(() => changed.toZPL()).toThrow(`${name} changes a ZPL prefix character`);
  });

  test('throws when a variable has no sample and no data', () => {
    const noSample = base().text({ at: { x: 0, y: 0 }, text: variable('v') });
    expect(() => noSample.toZPL()).toThrow('Missing value for {{v}}');
    expect(noSample.toZPL({ v: 7 })).toContain('^FD7^FS');
  });

  test('keeps falsy and unicode samples intact', () => {
    const out = base()
      .text({ at: { x: 0, y: 0 }, text: `[${variable('a', '')}]` })
      .text({ at: { x: 0, y: 0 }, text: variable('b', 0) })
      .text({ at: { x: 0, y: 0 }, text: variable('c', 'Zoë ✓ 東京') })
      .toZPL();
    expect(out).toContain('^FD[]^FS');
    expect(out).toContain('^FD0^FS');
    expect(out).toContain('^FDZoë ✓ 東京^FS');
  });

  test('works inside literal text and convenience methods', () => {
    const out = base()
      .text({
        at: { x: 0, y: 0 },
        text: `Order #${variable('id', '42')} for ${variable('who', 'Al')}`,
      })
      .qr({ at: { x: 0, y: 0 }, text: variable('url', 'https://x') })
      .addressBlock({ at: { x: 0, y: 0 }, lines: [variable('l1', 'Line 1'), 'Fixed'] })
      .gs1_128({ at: { x: 0, y: 0 }, ai: { '01': variable('gtin', '09506000134352') } })
      .toJSON().zpl;
    expect(out).toContain('^FDOrder #{{id}} for {{who}}^FS');
    expect(out).toContain('^FD{{url}}^FS');
    expect(out).toContain('^FD{{l1}}^FS');
    expect(out).toContain('^FD(01){{gtin}}^FS');
  });

  test('uses an explicit ^FH indicator for escaping', () => {
    const out = base()
      .barcode({
        at: { x: 0, y: 0 },
        type: Barcode.Code128,
        data: variable('v', 'a^b'),
        hexIndicator: '\\',
      })
      .toZPL();
    expect(out).toContain('^FH\\^FDa\\5Eb^FS');
  });

  test('honors a space hexIndicator', () => {
    const out = base()
      .barcode({
        at: { x: 0, y: 0 },
        type: Barcode.Code128,
        data: variable('v', 'a^b'),
        hexIndicator: ' ',
      })
      .toZPL();
    expect(out).toContain('^FH ^FDa 5Eb^FS');
  });

  test('supports ^FV field data', () => {
    const parsed = Label.parse(`^XA^FO1,1^FV${variable('v', 's')}^FS^XZ`);
    expect(parsed.toJSON().zpl).toBe('^XA^FO1,1^FV{{v}}^FS^XZ');
    expect(parsed.toZPL()).toBe('^XA^FO1,1^FVs^FS^XZ');
  });

  test('keeps literal private-use text next to variables', () => {
    const literal = '\uE0000\uE001';
    const out = base()
      .text({ at: { x: 0, y: 0 }, text: `${literal} ${variable('v', 'x')}` })
      .toZPL();
    expect(out).toContain(`^FD${literal} x^FS`);
  });

  test('rejects variables outside field data', () => {
    const commented = base().comment(`note ${variable('v', 'x')}`);
    const msg = 'Variable {{v}} can only be used in field data (^FD/^FV).';
    expect(() => commented.toZPL()).toThrow(msg);
    expect(() => commented.toJSON()).toThrow(msg);
  });

  test('a repeated name may omit its sample but not conflict', () => {
    const ok = base()
      .text({ at: { x: 0, y: 0 }, text: variable('v') })
      .text({ at: { x: 0, y: 0 }, text: variable('v', 'S') })
      .text({ at: { x: 0, y: 0 }, text: variable('v') })
      .text({ at: { x: 0, y: 0 }, text: variable('v', 'S') });
    expect(ok.toZPL().match(/\^FDS\^FS/g)).toHaveLength(4);

    const conflict = base()
      .text({ at: { x: 0, y: 0 }, text: variable('v', 'A') })
      .text({ at: { x: 0, y: 0 }, text: variable('v', 'B') });
    expect(() => conflict.toZPL()).toThrow('Variable {{v}} has conflicting samples: "A" and "B".');
  });

  test('labels without variables ignore data and emit unchanged', () => {
    const plain = base().text({ at: { x: 0, y: 0 }, text: 'Literal {{notAVar}}' });
    expect(plain.toZPL({ notAVar: 'x' })).toBe(plain.toZPL());
    expect(plain.toZPL()).toContain('^FDLiteral {{notAVar}}^FS');
  });

  test('ZPLProgram rejects variables in program-level commands', () => {
    const msg =
      'Variables are only supported inside labels; render them with label.toZPL(data) before adding to a ZPLProgram.';
    const program = ZPLProgram.create();
    expect(() => program.rfid({ epc: variable('epc', 'ABC') }).toZPL()).toThrow(msg);
    expect(() => program.raw(`^FX ${variable('v', 'x')}`).toZPL()).toThrow(msg);
    expect(() => program.comment(variable('v', 'x')).toZPL()).toThrow(msg);
  });

  test('treats stray or malformed marker characters as literal text', () => {
    for (const literal of [
      '\uE002',
      '\uE004',
      '\uE002 bad name\uE004',
      '\uE002v\uE003XYZ\uE004',
      '\uE002v\uE003ABC\uE004',
      '\uE002v\uE00341\uE00342\uE004',
    ]) {
      expect(hasVariables(literal)).toBe(false);
      expect(ZPLProgram.create().raw(literal).toZPL()).toBe(literal);
      const lbl = base().text({ at: { x: 0, y: 0 }, text: `${literal}${variable('v', 'x')}` });
      expect(lbl.toZPL()).toContain(`^FD${literal}x^FS`);
      expect(lbl.toJSON().variables).toEqual([{ name: 'v', sample: 'x' }]);
    }
    expect(hasVariables(variable('v'))).toBe(true);
    expect(hasVariables(variable('v', 'sample'))).toBe(true);
  });

  test('ZPLProgram.label() renders samples', () => {
    const out = ZPLProgram.create().label(lbl).toZPL();
    expect(out).toContain('^FDJane Doe^FS');
  });
});

describe('template JSON', () => {
  const lbl = base()
    .text({ at: { x: 10, y: 10 }, text: variable('customerName', 'Jane Doe') })
    .text({ at: { x: 10, y: 40 }, text: variable('orderId') })
    .text({ at: { x: 10, y: 70 }, text: variable('customerName') });

  test('toJSON() returns everything needed to save and reload', () => {
    expect(lbl.toJSON()).toEqual({
      version: 1,
      dpi: 203,
      units: Units.Dot,
      width: 400,
      height: 300,
      variables: [{ name: 'customerName', sample: 'Jane Doe' }, { name: 'orderId' }],
      zpl:
        `${HEAD}^FO10,10^AAN,28,28^FD{{customerName}}^FS` +
        '^FO10,40^AAN,28,28^FD{{orderId}}^FS^FO10,70^AAN,28,28^FD{{customerName}}^FS^XZ',
    });
  });

  test('JSON.stringify(label) uses toJSON()', () => {
    expect(JSON.parse(JSON.stringify(lbl))).toEqual(lbl.toJSON());
  });

  test('reports size in label units and omits it when unset', () => {
    const inch = Label.create({ w: 4, h: 6, units: Units.Inch });
    expect(inch.toJSON()).toMatchObject({ units: Units.Inch, width: 4, height: 6 });

    const bare = Label.parse('^XA^FO1,1^FDx^FS^XZ').toJSON();
    expect(bare).not.toHaveProperty('width');
    expect(bare).not.toHaveProperty('height');
    expect(bare.variables).toEqual([]);
  });

  test('lists literal placeholders as variables, in order of appearance', () => {
    expect(Label.parse('^XA^FD{{sku}}^FS^XZ').toJSON().variables).toEqual([{ name: 'sku' }]);
    const mixed = Label.parse('^XA^FD{{first}}^FS^XZ').text({
      at: { x: 0, y: 0 },
      text: variable('second', 'S'),
    });
    expect(mixed.toJSON().variables).toEqual([{ name: 'first' }, { name: 'second', sample: 'S' }]);
    expect(() => Label.parse('^XA^FD{{ bad name }}^FS^XZ').toJSON()).toThrow(
      /Malformed placeholder/,
    );
  });

  test('ZPLTemplate.fromJSON() round-trips objects and strings', () => {
    const data = { customerName: 'Bob', orderId: 'A-1' };
    const fromObj = ZPLTemplate.fromJSON(lbl.toJSON());
    const fromStr = ZPLTemplate.fromJSON(JSON.stringify(lbl));
    expect(fromObj.fields).toEqual(['customerName', 'orderId']);
    expect(fromStr.render(data)).toBe(lbl.toZPL(data));
    expect(fromObj.render(data)).toBe(lbl.toZPL(data));
    expect(() => fromObj.render({ orderId: 'A-1' })).toThrow('Missing value for {{customerName}}');
  });

  test('ZPLTemplate.fromJSON() lets options override the document', () => {
    const doc = Label.create({ w: 50, h: 30, dpi: 300, units: Units.Millimeter })
      .text({ at: { x: 1, y: 1 }, text: variable('v') })
      .toJSON();
    expect(ZPLTemplate.fromJSON(doc).toLabel({ v: 'x' }).cfg).toEqual({
      dpi: 300,
      units: Units.Millimeter,
    });
    const loose = ZPLTemplate.fromJSON(doc, { strict: false, dpi: 600 });
    expect(loose.render({})).toContain('^FD^FS');
    expect(loose.toLabel({}).cfg.dpi).toBe(600);
  });

  test('ZPLTemplate.fromJSON() rejects unknown versions', () => {
    const doc = { ...lbl.toJSON(), version: 2 } as unknown as Parameters<
      typeof ZPLTemplate.fromJSON
    >[0];
    expect(() => ZPLTemplate.fromJSON(doc)).toThrow('Unsupported template JSON version: 2');
  });
});

describe('guards for data-dependent methods', () => {
  test('barcodeCentered needs an explicit width for variable data', () => {
    const at = { y: 10 };
    expect(() =>
      base().barcodeCentered({ ...at, type: Barcode.Code128, data: variable('v', '123') }),
    ).toThrow(
      'barcodeCentered cannot estimate the width of variable data; pass `width` explicitly.',
    );

    const withWidth = base().barcodeCentered({
      ...at,
      type: Barcode.Code128,
      data: variable('v', '123'),
      width: 200,
    });
    expect(withWidth.toJSON().zpl).toContain('^FO100,10');

    const fixed = base().barcodeCentered({ ...at, type: Barcode.EAN13, data: variable('v') });
    expect(fixed.toJSON().zpl).toContain('^FD{{v}}^FS');
  });

  test('RFID USER/TID writes need an explicit length for variable data', () => {
    expect(() => base().rfid({ epc: variable('epc'), bank: RFIDBank.USER })).toThrow(
      'RFID USER/TID writes with variable data need an explicit `length`.',
    );
    expect(
      base()
        .rfid({ epc: variable('epc'), bank: RFIDBank.TID, length: 6 })
        .toJSON().zpl,
    ).toContain('^RFW,T,0,6^FD{{epc}}^FS');
    expect(
      base()
        .epc({ epc: variable('epc') })
        .toJSON().zpl,
    ).toContain('^RFW,H^FD{{epc}}^FS');
  });
});
