import { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import type { NewsItem, NewsTopic } from '../../shared/types';
import { ago, int } from '../lib/format';
import { inBox, type Box } from '../lib/geo';
import { t, tn } from '../lib/i18n';
import { normArabic } from '../lib/assistant/intents';
import { languageName, NEWS_TOPIC } from './Detail';

const TOPICS: (NewsTopic | 'all')[] = ['all', 'conflict', 'disaster', 'politics', 'economy', 'health', 'crime', 'protest', 'other'];
type LangFilter = 'all' | 'eng' | 'ara' | 'other';

interface Props {
  items: NewsItem[];
  loading: boolean;
  error: string | null;
  now: number;
  bounds: Box;
  selectedId: string | null;
  onPick(item: NewsItem): void;
}

export function filterNews(items: NewsItem[], q: string, topic: NewsTopic | 'all', lang: LangFilter): NewsItem[] {
  const words = normArabic(q.trim().toLowerCase()).split(/\s+/).filter(Boolean);
  return items.filter(
    (n) =>
      (topic === 'all' || n.topic === topic) &&
      (lang === 'all' || (lang === 'other' ? n.lang !== 'eng' && n.lang !== 'ara' : n.lang === lang)) &&
      (words.length === 0 || words.every((w) => normArabic(`${n.title} ${n.place ?? ''} ${n.domain}`.toLowerCase()).includes(w))),
  );
}

/**
 * World news as it is published: newest first, every outlet GDELT reads, in
 * every language it reads. Filters only narrow what you see; nothing is
 * hidden by default.
 */
export function News(p: Props) {
  const [q, setQ] = useState('');
  const [topic, setTopic] = useState<NewsTopic | 'all'>('all');
  const [lang, setLang] = useState<LangFilter>('all');
  const [onScreen, setOnScreen] = useState(false);

  const list = useMemo(() => {
    const out = filterNews(p.items, q, topic, lang);
    return onScreen ? out.filter((n) => n.lat !== undefined && n.lon !== undefined && inBox(n.lon, n.lat, p.bounds)) : out;
  }, [p.items, q, topic, lang, onScreen, p.bounds]);
  const rows = list.slice(0, 200);

  return (
    <section className="news" aria-labelledby="news-title">
      <header className="panel-head">
        <h2 id="news-title">{t('World news')}</h2>
        <span className="soft news-count">{tn(p.items.length, '{n} headline', '{n} headlines', { n: int(p.items.length) })}</span>
      </header>
      <label className="news-search">
        <Search size={15} aria-hidden="true" />
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t('Search headlines, places, outlets')}
          aria-label={t('Search headlines, places, outlets')}
          maxLength={80}
          dir="auto"
        />
      </label>
      <div className="news-topics" role="radiogroup" aria-label={t('Topic')}>
        {TOPICS.map((tp) => (
          <button key={tp} type="button" role="radio" aria-checked={topic === tp} className="news-chip" onClick={() => setTopic(tp)}>
            {tp === 'all' ? t('All') : t(NEWS_TOPIC[tp])}
          </button>
        ))}
      </div>
      <div className="news-filters">
        <div className="segmented small" role="radiogroup" aria-label={t('Language')}>
          {(['all', 'eng', 'ara', 'other'] as LangFilter[]).map((l) => (
            <button key={l} type="button" role="radio" aria-checked={lang === l} onClick={() => setLang(l)}>
              {l === 'all' ? t('All') : l === 'other' ? t('Other languages') : languageName(l)}
            </button>
          ))}
        </div>
        <label className="check">
          <input type="checkbox" checked={onScreen} onChange={(e) => setOnScreen(e.target.checked)} />
          <span>{t('On screen')}</span>
        </label>
      </div>
      <p className="news-note">{t('Headlines as published, from outlets worldwide. Not checked by Marsad.')}</p>

      {p.error && !p.items.length ? (
        <p className="callout warn">{t('World news is not available right now.')}</p>
      ) : rows.length === 0 ? (
        <p className="empty">{p.loading && !p.items.length ? t('Loading the latest headlines.') : t('No headlines match.')}</p>
      ) : (
        <ol className="rows news-rows">
          {rows.map((n) => (
            <li key={n.id}>
              <button
                type="button"
                className="row news-row"
                aria-current={p.selectedId === n.id ? 'true' : undefined}
                onClick={() => p.onPick(n)}
              >
                <span className={`news-mark topic-${n.topic}`} aria-hidden="true" />
                <span className="row-text">
                  <span className="row-title" dir="auto">
                    {n.title}
                  </span>
                  <span className="row-place">
                    {n.domain}
                    {n.lang !== 'eng' && <span className="news-lang">{languageName(n.lang)}</span>}
                    {n.place ? ` · ${n.place.split(',')[0]}` : ''}
                  </span>
                </span>
                <time className="row-time" dateTime={new Date(n.time).toISOString()}>
                  {ago(n.time, p.now)}
                </time>
              </button>
            </li>
          ))}
        </ol>
      )}
      {list.length > rows.length && (
        <p className="more">{t('Showing the newest {shown} of {all}. Search or pick a topic to narrow it.', { shown: rows.length, all: int(list.length) })}</p>
      )}
      <p className="fine">
        {t('Source:')}{' '}
        <a href="https://www.gdeltproject.org/" target="_blank" rel="noopener noreferrer">
          The GDELT Project
        </a>
      </p>
    </section>
  );
}
