// src/core/template-codegen.ts
// Generate a TypeScript interface for a saved template's render data (build-time tooling).

import type { LabelTemplateJSON } from './template.js';
import { ZPLTemplate } from './template.js';
import { assertName } from './variable.js';

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

/**
 * Names that cannot be used for an interface in a module: reserved words (including strict-mode
 * ones and top-level `await`), built-in type names, and the generated import. Contextual keywords
 * such as `type`, `declare` or `namespace` are valid interface names and are allowed.
 */
const RESERVED_TYPE_NAMES = new Set(
  (
    'break case catch class const continue debugger default delete do else enum export extends ' +
    'false finally for function if import in instanceof new null return super switch this throw ' +
    'true try typeof var void while with implements interface let package private protected ' +
    'public static yield await any bigint boolean never number object string symbol undefined unknown ' +
    'TemplateValue'
  ).split(' '),
);

const propKey = (key: string): string => (IDENTIFIER.test(key) ? key : JSON.stringify(key));

/**
 * Generate TypeScript source for the render data of a saved template.
 *
 * @remarks
 * Intended for build scripts: generate a `.ts` file from templates saved by an editor, then
 * pass the type to `ZPLTemplate.fromJSON<YourData>(json)`.
 *
 * @param source - A document from `Label.toJSON()`, a compiled `ZPLTemplate`, or a list of names.
 *   A document's fields are read from its compiled `zpl`, not just its `variables` list.
 * @param name - Interface name, e.g. `ShippingLabelData`.
 *
 * @example
 * ```typescript
 * writeFileSync('shipping-label.ts', generateDataType(savedDoc, 'ShippingLabelData'));
 * // import type { TemplateValue } from '@schie/fluent-zpl';
 * //
 * // export interface ShippingLabelData {
 * //   customerName: TemplateValue;
 * //   orderId: TemplateValue;
 * // }
 * ```
 */
export function generateDataType(
  source: LabelTemplateJSON | ZPLTemplate<unknown> | readonly string[],
  name: string,
): string {
  if (!IDENTIFIER.test(name) || RESERVED_TYPE_NAMES.has(name)) {
    throw new Error(`Invalid interface name "${name}"`);
  }

  const fields: readonly string[] =
    'fields' in source
      ? source.fields
      : 'zpl' in source
        ? ZPLTemplate.fromJSON(source).fields
        : source;

  const props = [...new Set(fields)].map((field) => {
    assertName(field);
    return `  ${propKey(field)}: TemplateValue;\n`;
  });

  return [
    "import type { TemplateValue } from '@schie/fluent-zpl';",
    '',
    `export interface ${name} {${props.length ? `\n${props.join('')}` : ''}}`,
    '',
  ].join('\n');
}
