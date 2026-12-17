/**
 * The settings form: the hand-arranged Model, Providers and Keys groups at the top, then a
 * collapsible section for each other part of the configuration, generated from the schema.
 */
import { ChevronRightIcon } from 'lucide-react';
import type { ChangeEvent, ReactNode } from 'react';
import { useContext, useState } from 'react';

import { t } from '../../../../kernel/strings.ts';
import { Button } from '../components/ui/button.tsx';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '../components/ui/collapsible.tsx';
import { Input } from '../components/ui/input.tsx';
import { FieldShell, FormContext, ObjectList, ScalarField, SchemaFields } from './fields.tsx';
import type { Keys } from './store.ts';
import { getIn, keyNames } from './store.ts';

/** A collapsible section of the form; `paths` are the keys it holds. */
export interface Section {
  readonly id: string;
  readonly paths: readonly (readonly string[])[];
  readonly list?: {
    readonly addLabel: string;
    readonly template: Readonly<Record<string, unknown>>;
  };
}

/** The sections, in the prototype's order, then the rest of what applies on Workers. */
export const SECTIONS: readonly Section[] = [
  {
    id: 'mcp',
    paths: [['mcp', 'servers']],
    list: { addLabel: 'web.settings.section.mcp.add', template: { id: '', transport: 'http' } },
  },
  {
    id: 'agents',
    paths: [['agents']],
    list: { addLabel: 'web.settings.section.agents.add', template: { id: '' } },
  },
  { id: 'limits', paths: [['limits']] },
  { id: 'compaction', paths: [['compaction']] },
  { id: 'inbox', paths: [['inbox']] },
  { id: 'speech', paths: [['speech']] },
  {
    id: 'providers',
    paths: [
      ['providers', 'openai'],
      ['providers', 'anthropic'],
    ],
  },
  { id: 'a2a', paths: [['a2a']] },
  { id: 'heartbeat', paths: [['heartbeat']] },
  { id: 'o11y', paths: [['o11y']] },
  { id: 'durable', paths: [['durable']] },
  { id: 'general', paths: [['locale']] },
];

/** The section that holds `key`, if any. */
export function sectionOf(key: string): string | undefined {
  return SECTIONS.find((section: Section) =>
    section.paths.some((path: readonly string[]) => `${key}.`.startsWith(`${path.join('.')}.`)),
  )?.id;
}

const GROUP = 'mb-4 rounded-lg border px-4 py-3';
const LEGEND = 'px-1 font-semibold';
const EFFORTS = ['low', 'medium', 'high'];

function ModelGroup(): ReactNode {
  const form = useContext(FormContext);
  const effort = getIn(form.doc, ['model', 'effort']);
  const current = typeof effort === 'string' ? effort : 'medium';
  const error = form.errors.get('model.effort');
  return (
    <fieldset className={GROUP}>
      <legend className={LEGEND}>{t('web.settings.model')}</legend>
      <ScalarField
        path={['model', 'llm']}
        label={
          <>
            {t('web.settings.model.llm')} (<code>model.llm</code>)
          </>
        }
        hint={t('web.settings.model.llm.hint')}
        placeholder={t('web.settings.model.llm.placeholder')}
      />
      <FieldShell
        id="cfg-model-effort"
        label={
          <>
            {t('web.settings.model.effort')} (<code>model.effort</code>)
          </>
        }
        error={error}
        control={(describedBy: string | undefined) => (
          <select
            id="cfg-model-effort"
            aria-describedby={describedBy}
            className="h-8 w-full rounded-lg border border-input bg-background px-2.5 text-sm"
            value={current}
            onChange={(event: ChangeEvent<HTMLSelectElement>) => {
              form.set(['model', 'effort'], event.target.value);
            }}
          >
            {[...new Set([...EFFORTS, current])].map((option: string) => (
              <option key={option}>{option}</option>
            ))}
          </select>
        )}
      />
    </fieldset>
  );
}

function ProvidersGroup(): ReactNode {
  return (
    <fieldset className={GROUP}>
      <legend className={LEGEND}>{t('web.settings.providers')}</legend>
      <ScalarField
        path={['providers', 'openai', 'base_url']}
        label={
          <>
            {t('web.settings.providers.openai.url')} <code>base_url</code>{' '}
            {t('web.settings.optional')}
          </>
        }
        placeholder="https://api.openai.com/v1"
      />
      <ObjectList
        path={['providers', 'compatible']}
        title={(item: Readonly<Record<string, unknown>>) =>
          t('web.settings.providers.compatible', {
            id: typeof item['id'] === 'string' ? item['id'] : '',
          })
        }
        addLabel={t('web.settings.providers.add')}
        template={{ id: '', base_url: '' }}
      />
    </fieldset>
  );
}

/** A key: a password field with a Show toggle; never autocompleted. */
function KeyField(props: {
  readonly name: string;
  readonly where: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
}): ReactNode {
  const [shown, setShown] = useState(false);
  const id = `key-${props.name}`;
  return (
    <FieldShell
      id={id}
      label={
        <>
          {props.name}{' '}
          <span className="rounded-full border px-1.5 text-xs font-normal text-muted-foreground">
            {props.where}
          </span>
        </>
      }
      error={undefined}
      control={() => (
        <div className="flex items-center gap-2">
          <Input
            id={id}
            type={shown ? 'text' : 'password'}
            autoComplete="off"
            spellCheck={false}
            value={props.value}
            onChange={(event: ChangeEvent<HTMLInputElement>) => {
              props.onChange(event.target.value);
            }}
          />
          <Button
            variant="outline"
            aria-controls={id}
            aria-pressed={shown}
            onClick={() => {
              setShown(!shown);
            }}
          >
            {shown ? t('web.settings.keys.hide') : t('web.settings.keys.show')}
          </Button>
        </div>
      )}
    />
  );
}

function KeysGroup(props: {
  readonly keys: Keys;
  readonly onKeys: (keys: Keys) => void;
}): ReactNode {
  const form = useContext(FormContext);
  return (
    <fieldset className={GROUP}>
      <legend className={LEGEND}>{t('web.settings.keys')}</legend>
      <p className="mt-0 text-[13px] text-muted-foreground">{t('web.settings.keys.hint')}</p>
      {keyNames(form.doc).map(({ name, where }) => (
        <KeyField
          key={name}
          name={name}
          where={where}
          value={props.keys[name] ?? ''}
          onChange={(value: string) => {
            props.onKeys({ ...props.keys, [name]: value });
          }}
        />
      ))}
    </fieldset>
  );
}

/** One collapsible section, open while its id is in `open`. */
function SectionView(props: {
  readonly section: Section;
  readonly open: boolean;
  readonly onOpen: (open: boolean) => void;
}): ReactNode {
  const { section } = props;
  const { list } = section;
  return (
    <Collapsible open={props.open} onOpenChange={props.onOpen} className="mb-2.5 rounded-lg border">
      <CollapsibleTrigger className="flex w-full items-center gap-2 rounded-lg px-4 py-2.5 text-left font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
        <ChevronRightIcon
          aria-hidden="true"
          className="size-4 transition-transform in-data-[panel-open]:rotate-90"
        />
        {t(`web.settings.section.${section.id}`)}
      </CollapsibleTrigger>
      <CollapsibleContent keepMounted className="px-4 pb-3">
        {section.paths.length === 0 && (
          <p className="text-[13px] text-muted-foreground">{t('web.settings.unavailable')}</p>
        )}
        {list === undefined ? (
          section.paths.map((path: readonly string[]) => (
            <SchemaFields key={path.join('.')} path={path} />
          ))
        ) : (
          <ObjectList
            path={section.paths[0] ?? []}
            title={(item: Readonly<Record<string, unknown>>, index: number) =>
              typeof item['id'] === 'string' && item['id'] !== '' ? item['id'] : String(index + 1)
            }
            addLabel={t(list.addLabel)}
            template={list.template}
          />
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}

/** The form view: groups, then sections, then what this deployment does not offer. */
export function SettingsForm(props: {
  readonly keys: Keys;
  readonly onKeys: (keys: Keys) => void;
  readonly open: ReadonlySet<string>;
  readonly onOpen: (id: string, open: boolean) => void;
}): ReactNode {
  return (
    <>
      <ModelGroup />
      <ProvidersGroup />
      <KeysGroup keys={props.keys} onKeys={props.onKeys} />
      {SECTIONS.map((section: Section) => (
        <SectionView
          key={section.id}
          section={section}
          open={props.open.has(section.id)}
          onOpen={(open: boolean) => {
            props.onOpen(section.id, open);
          }}
        />
      ))}
      <SectionView
        section={{ id: 'unavailable', paths: [] }}
        open={props.open.has('unavailable')}
        onOpen={(open: boolean) => {
          props.onOpen('unavailable', open);
        }}
      />
    </>
  );
}
