import { escapeField, hexEscape } from '../../src/core/field-escape.js';

describe('field escaping', () => {
  test('hexEscape escapes ^, ~ and the indicator', () => {
    expect(hexEscape('a^b~c#d', '#')).toBe('a#5Eb#7Ec#23d');
  });

  test('leaves fields without ^ or ~ in values unchanged', () => {
    expect(
      escapeField(
        [
          { text: 'a_', kind: 'literal' },
          { text: '^', kind: 'raw' },
          { text: 'b', kind: 'escaped' },
        ],
        null,
      ),
    ).toEqual({ texts: ['a_', '^', 'b'], addsFieldHex: false });
  });

  test('adds ^FH and escapes literal underscores when a value needs it', () => {
    expect(
      escapeField(
        [
          { text: 'a_', kind: 'literal' },
          { text: '^', kind: 'raw' },
          { text: '~_', kind: 'escaped' },
        ],
        null,
      ),
    ).toEqual({ texts: ['a_5F', '^', '_7E_5F'], addsFieldHex: true });
  });

  test("uses the field's own indicator without touching literal text", () => {
    expect(
      escapeField(
        [
          { text: 'a#', kind: 'literal' },
          { text: '#^', kind: 'escaped' },
        ],
        '#',
      ),
    ).toEqual({ texts: ['a#', '#23#5E'], addsFieldHex: false });
  });
});
