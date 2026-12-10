import { useMemo } from 'react';
import type { GeoEvent, Severity } from '../../shared/types';
import { ago, int } from '../lib/format';
import { t, tn, tTitle } from '../lib/i18n';
import { Mark } from './Mark';

interface Props {
  events: GeoEvent[];
  minSeverity: Severity;
  inViewOnly: boolean;
  selectedId: string | null;
  now: number;
  onMinSeverity(s: Severity): void;
  onInViewOnly(v: boolean): void;
  onPick(e: GeoEvent): void;
  emptyHint: string;
  /** preliminary reports hidden by the confirmed-only setting */
  held: number;
  onShowAll(): void;
}

const LEVELS: { value: Severity; label: string }[] = [
  { value: 0, label: 'All' },
  { value: 1, label: 'Notable' },
  { value: 2, label: 'Serious' },
];

export function Feed(p: Props) {
  const rows = useMemo(() => p.events.slice(0, 300), [p.events]);
  return (
    <section className="feed" aria-labelledby="feed-title">
      <header className="panel-head">
        <h2 id="feed-title">{t('Latest')}</h2>
        <div className="segmented" role="radiogroup" aria-label={t('Lowest severity to list')}>
          {LEVELS.map((l) => (
            <button
              key={l.value}
              type="button"
              role="radio"
              aria-checked={p.minSeverity === l.value}
              onClick={() => p.onMinSeverity(l.value)}
            >
              {t(l.label)}
            </button>
          ))}
        </div>
      </header>
      <label className="check">
        <input
          type="checkbox"
          checked={p.inViewOnly}
          onChange={(e) => p.onInViewOnly(e.target.checked)}
        />
        <span>{t('Only what is on screen')}</span>
      </label>

      {p.held > 0 && (
        <p className="held">
          {tn(p.held, '{n} preliminary report is held back until confirmed.', '{n} preliminary reports are held back until confirmed.')}{' '}
          <button type="button" className="link" onClick={p.onShowAll}>
            {t('Show them, labelled')}
          </button>
        </p>
      )}

      {rows.length === 0 ? (
        <p className="empty">{p.emptyHint}</p>
      ) : (
        <ol className="rows">
          {rows.map((e) => (
            <li key={e.id}>
              <button
                type="button"
                className="row"
                aria-current={p.selectedId === e.id ? 'true' : undefined}
                onClick={() => p.onPick(e)}
              >
                <Mark layer={e.layer} severity={e.severity} />
                <span className="row-text">
                  <span className="row-title">{tTitle(e.title)}</span>
                  <span className="row-place">
                    {e.verification === 'preliminary' && <span className="prelim">{t('Preliminary')}</span>}
                    {e.place}
                  </span>
                </span>
                <time className="row-time" dateTime={new Date(e.time).toISOString()}>
                  {ago(e.time, p.now)}
                </time>
              </button>
            </li>
          ))}
        </ol>
      )}
      {p.events.length > rows.length && (
        <p className="more">
          {t('Showing the newest {shown} of {all}. Narrow the list with the filters above.', { shown: int(rows.length), all: int(p.events.length) })}
        </p>
      )}
    </section>
  );
}
