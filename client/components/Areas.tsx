import { useState } from 'react';
import { Download, SquareDashed, Trash2 } from 'lucide-react';
import type { Severity } from '../../shared/types';
import type { WatchArea } from '../lib/watch';
import { t } from '../lib/i18n';

interface Props {
  areas: WatchArea[];
  drawing: boolean;
  pendingBox: boolean;
  notifyState: NotificationPermission | 'unsupported';
  notifyOn: boolean;
  onDraw(): void;
  onCancelDraw(): void;
  onSavePending(name: string, minSeverity: Severity): void;
  onDiscardPending(): void;
  onRemove(id: string): void;
  onFocus(area: WatchArea): void;
  onExport(area: WatchArea): void;
  onNotify(on: boolean): void;
}

const LEVELS: { value: Severity; label: string }[] = [
  { value: 0, label: 'Anything' },
  { value: 1, label: 'Notable and up' },
  { value: 2, label: 'Serious and up' },
  { value: 3, label: 'Severe only' },
];

export function Areas(p: Props) {
  const [name, setName] = useState('');
  const [level, setLevel] = useState<Severity>(1);

  return (
    <section className="areas" aria-labelledby="areas-title">
      <header className="panel-head">
        <h2 id="areas-title">{t('Watch areas')}</h2>
        {!p.drawing && !p.pendingBox && p.areas.length < 50 && (
          <button type="button" className="btn small" onClick={p.onDraw}>
            <SquareDashed size={15} aria-hidden="true" />
            {t('Draw')}
          </button>
        )}
      </header>

      {p.drawing && (
        <div className="callout" role="status">
          <p>{t('Drag a box on the map around the place you want to watch.')}</p>
          <button type="button" className="link" onClick={p.onCancelDraw}>
            {t('Cancel')}
          </button>
        </div>
      )}

      {p.pendingBox && (
        <form
          className="area-form"
          onSubmit={(e) => {
            e.preventDefault();
            const n = name.trim().slice(0, 60) || t('Untitled area');
            p.onSavePending(n, level);
            setName('');
          }}
        >
          <label>
            <span>{t('Name')}</span>
            <input
              autoFocus
              value={name}
              maxLength={60}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('Home, office, family in Kochi')}
            />
          </label>
          <label>
            <span>{t('Tell me about')}</span>
            <select value={level} onChange={(e) => setLevel(Number(e.target.value) as Severity)}>
              {LEVELS.map((l) => (
                <option key={l.value} value={l.value}>
                  {t(l.label)}
                </option>
              ))}
            </select>
          </label>
          <div className="form-actions">
            <button type="submit" className="btn primary small">
              {t('Save area')}
            </button>
            <button type="button" className="link" onClick={p.onDiscardPending}>
              {t('Discard')}
            </button>
          </div>
        </form>
      )}

      {p.areas.length === 0 && !p.drawing && !p.pendingBox ? (
        <p className="empty">
          {t('Draw a box around a city or region and Marsad will flag anything new that happens inside it. Areas stay in this browser and are never sent anywhere.')}
        </p>
      ) : (
        <ul className="area-list">
          {p.areas.map((a) => (
            <li key={a.id} className="area">
              <button type="button" className="area-name" onClick={() => p.onFocus(a)}>
                {a.name}
                <span>{t(LEVELS[a.minSeverity].label)}</span>
              </button>
              <button
                type="button"
                className="icon-btn"
                onClick={() => p.onExport(a)}
                aria-label={t('Download {name} with its events as GeoJSON', { name: a.name })}
              >
                <Download size={16} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="icon-btn"
                onClick={() => p.onRemove(a.id)}
                aria-label={t('Stop watching {name}', { name: a.name })}
              >
                <Trash2 size={16} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}

      {p.areas.length > 0 && p.notifyState !== 'unsupported' && (
        <label className="check">
          <input
            type="checkbox"
            checked={p.notifyOn && p.notifyState === 'granted'}
            disabled={p.notifyState === 'denied'}
            onChange={(e) => p.onNotify(e.target.checked)}
          />
          <span>
            {p.notifyState === 'denied'
              ? t('Notifications are blocked for this site in your browser settings')
              : t('Also send a browser notification while this tab is open')}
          </span>
        </label>
      )}
    </section>
  );
}
