import type { SourceHealth } from '../../shared/types';
import { ago, int } from '../lib/format';
import { t, tn } from '../lib/i18n';
import { Fresh, freshLabel } from './Fresh';

export function Sources({ sources, now, error }: { sources: SourceHealth[]; now: number; error: string | null }) {
  return (
    <section className="sources" aria-labelledby="sources-title">
      <header className="panel-head">
        <h2 id="sources-title">{t('Sources')}</h2>
      </header>
      {error && <p className="callout warn">{t('Cannot reach the Marsad server. Retrying.')}</p>}
      <ul>
        {sources.map((s) => (
          <li key={s.id} className="source">
            <Fresh state={s.state} />
            <div>
              <p className="source-name">{t(s.name)}</p>
              <p className="source-meta">
                {s.publisher}
                <br />
                {s.state === 'waiting'
                  ? s.id === 'adsb'
                    ? t('Loads when the aircraft layer is on')
                    : s.id === 'ais'
                      ? t('Loads when the ships layer is on')
                      : t('Waiting for the first update')
                  : t('{state}, updated {ago}', { state: freshLabel(s.state), ago: ago(s.updatedAt, now) }) +
                    (s.items ? `, ${tn(s.items, '{n} item', '{n} items', { n: int(s.items) })}` : '') +
                    (s.rejected ? `, ${tn(s.rejected, '{n} rejected by checks', '{n} rejected by checks', { n: int(s.rejected) })}` : '')}
              </p>
              {s.lastError && s.state !== 'live' && <p className="source-error">{t('Last try: {error}', { error: s.lastError })}</p>}
            </div>
          </li>
        ))}
      </ul>
      <p className="fine">
        {t('Marsad keeps one copy of each feed and refreshes it on a schedule, so visitors never add load to the publishers. When a feed fails, the last good copy stays up and is marked stale.')}
      </p>
    </section>
  );
}
