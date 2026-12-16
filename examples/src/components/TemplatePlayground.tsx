import {
  Barcode,
  FontFamily,
  generateDataType,
  Justify,
  Label,
  variable,
  type TemplateData,
} from '@schie/fluent-zpl';
import { useMemo, useState, type FC } from 'react';
import { curryInch, curryMm } from '../_shared';
import { TagCard, type TagCardProps } from './TagCard';

const wInch = 3;
const hInch = 1;
const w = curryInch(wInch);
const h = curryInch(hInch);

// Built once with the fluent API; variables carry sample values for previews.
const label = Label.create({ w, h })
  .text({
    at: { x: 30, y: 25 },
    font: { family: FontFamily.Zero, h: curryMm(3), w: curryMm(2.5) },
    wrap: { width: Math.floor(w * 0.6), lines: 2, justify: Justify.Left },
    text: variable('productName', 'Trail Runner Jacket'),
  })
  .text({
    at: { x: 30, y: 150 },
    font: { family: FontFamily.A, h: curryMm(1.6), w: curryMm(1.4) },
    text: `Size ${variable('size', 'M')} / ${variable('color', 'Red')}`,
  })
  .text({
    at: { x: Math.floor(w * 0.65), y: 25 },
    font: { family: FontFamily.Zero, h: curryMm(4), w: curryMm(3.5) },
    wrap: { width: Math.floor(w * 0.33), justify: Justify.Right },
    text: variable('price', '$29.99'),
  })
  .barcode({
    at: { x: 30, y: 200 },
    type: Barcode.Code128,
    height: 60,
    module: 2,
    data: variable('sku', '123456789012'),
  });

const doc = label.toJSON();
const template = label.toTemplate();
const initialData = Object.fromEntries(doc.variables.map((v) => [v.name, v.sample ?? '']));

type Tab = 'template' | 'json' | 'types';

/** Treat empty inputs as missing so `check()` reports them. */
const toData = (values: Record<string, string>): TemplateData =>
  Object.fromEntries(Object.entries(values).filter(([, v]) => v !== ''));

type Props = Pick<TagCardProps, 'onDetailClick'>;

export const TemplatePlayground: FC<Props> = ({ onDetailClick }) => {
  const [values, setValues] = useState<Record<string, string>>(initialData);
  const [tab, setTab] = useState<Tab>('template');

  const data = useMemo(() => toData(values), [values]);
  const result = useMemo(() => template.check(data), [data]);
  const zpl = useMemo(() => (result.ok ? template.render(data) : ''), [result, data]);

  const errorFor = (name: string) =>
    result.missing.includes(name)
      ? 'Required'
      : result.invalid.find((i) => i.name === name)?.reason;

  const tabContent: Record<Tab, string> = {
    template: doc.zpl.replace(/\^/g, '\n^').trim(),
    json: JSON.stringify(doc, null, 2),
    types: generateDataType(doc, 'ProductLabelData'),
  };

  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-xl font-bold">Templates</h2>
        <p className="text-sm opacity-70">
          Built with <code>variable(name, sample)</code>, saved with <code>label.toJSON()</code>,
          rendered with <code>template.render(data)</code>. Try a <code>^</code> or <code>~</code>{' '}
          in a field (escaped via <code>^FH</code>), or clear one (reported by <code>check()</code>
          ).
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <fieldset className="fieldset rounded-box bg-base-200 p-4">
          <legend className="fieldset-legend">Data</legend>
          {doc.variables.map(({ name }) => {
            const error = errorFor(name);
            return (
              <label key={name} className="flex flex-col gap-1">
                <span className="label font-mono">{name}</span>
                <input
                  className={`input input-sm w-full ${error ? 'input-error' : ''}`}
                  value={values[name]}
                  onChange={(e) => setValues((prev) => ({ ...prev, [name]: e.target.value }))}
                />
                {error && <span className="text-error text-xs">{error}</span>}
              </label>
            );
          })}
          <button className="btn btn-sm mt-2" onClick={() => setValues(initialData)}>
            Reset to samples
          </button>
        </fieldset>

        <div>
          {result.ok ? (
            <TagCard
              onDetailClick={onDetailClick}
              title={`${wInch}" x ${hInch}" Product Template`}
              description="Rendered from the template with the data on the left."
              zpl={zpl}
              widthInInches={wInch}
              heightInInches={hInch}
            />
          ) : (
            <div role="alert" className="alert alert-warning">
              Fix the highlighted fields to render the label.
            </div>
          )}
        </div>

        <div className="rounded-box bg-base-200 p-4">
          <div role="tablist" className="tabs tabs-box tabs-sm mb-3">
            {(
              [
                ['template', 'Template ZPL'],
                ['json', 'Saved JSON'],
                ['types', 'Data type'],
              ] as const
            ).map(([key, text]) => (
              <button
                key={key}
                role="tab"
                aria-selected={tab === key}
                className={`tab ${tab === key ? 'tab-active' : ''}`}
                onClick={() => setTab(key)}
              >
                {text}
              </button>
            ))}
          </div>
          <pre className="max-h-96 overflow-auto text-xs">
            <code>{tabContent[tab]}</code>
          </pre>
        </div>
      </div>
    </section>
  );
};
