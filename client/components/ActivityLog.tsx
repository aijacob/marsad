import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Download, ShieldAlert, ShieldCheck } from 'lucide-react';
import { logCsv, logEntries, logEvent, subscribeLog, verifyLog, type LogEntry } from '../lib/activity';
import { stamp } from '../lib/format';
import { t, tn } from '../lib/i18n';

/** What each kind of entry means, in words. */
export const LOG_LABEL: Record<string, string> = {
  'app.open': 'Marsad opened',
  'vault.unlock': 'Unlocked',
  'vault.unlock.failed': 'Wrong passphrase',
  'vault.lock': 'Locked',
  'vault.autolock': 'Locked after being idle',
  'vault.passphrase.set': 'Passphrase set',
  'vault.passphrase.removed': 'Passphrase removed',
  'vault.migrated': 'Saved data moved to the stronger encryption',
  'vault.wipeafter': 'Erase-after-wrong-passphrases changed',
  'backup.export': 'Encrypted backup downloaded',
  'backup.restore': 'Backup restored',
  'data.wipe': 'Everything erased',
  'log.export': 'Activity log downloaded',
  'settings.change': 'Settings changed',
  'layer.on': 'Layer switched on',
  'layer.off': 'Layer switched off',
  'camera.add': 'Camera added',
  'camera.remove': 'Camera removed',
  'camera.recognition.on': 'Object recognition switched on',
  'camera.recognition.off': 'Object recognition switched off',
  'camera.plates.on': 'Number plate reading switched on',
  'camera.plates.off': 'Number plate reading switched off',
  'camera.alerts': 'Camera alerts changed',
  'camera.every': 'Camera look interval changed',
  'camera.pin': 'Camera pinned to the wall',
  'camera.unpin': 'Camera taken off the wall',
  'camera.pins.clear': 'Camera wall cleared',
  'wall.open': 'Camera wall opened',
  'search.cameras': 'Cameras searched',
  'apikey.add': 'Your API key added',
  'apikey.remove': 'Your API key removed',
  'sighting.alert': 'Camera alert',
  'sightings.delete': 'Sightings deleted',
  'search.sightings': 'Sightings searched',
  teach: 'Taught a name',
  'teach.view': 'Taught a name for a view',
  'teach.photos': 'Taught from photos',
  'teach.wrong': 'Told it a name was wrong',
  'teach.not': 'Corrected the detector',
  forget: 'Forgot a name',
  'look.now': 'Looked at a camera now',
  'look.public': 'Looked at a public camera picture',
  'area.add': 'Watch area added',
  'area.remove': 'Watch area removed',
  'area.alert': 'Watch area alert',
  'push.on': 'Device alerts switched on',
  'push.off': 'Device alerts switched off',
  'push.test': 'Test alert sent',
  assistant: 'Asked the assistant',
  'open.event': 'Opened an event',
  'open.camera': 'Opened a public camera',
  'open.mycam': 'Opened one of your cameras',
  'open.aircraft': 'Opened an aircraft',
  'open.ship': 'Opened a ship',
  'open.news': 'Opened a news report',
  'open.satellite': 'Opened a satellite',
};

export const logLabel = (k: string) => t(LOG_LABEL[k] ?? k);

type Filter = 'all' | 'security' | 'cameras' | 'alerts';
const SECURITY = /^(vault|backup|data|log|push|apikey)\./;
const CAMERAS = /^(camera|wall|sighting|sightings|search|teach|forget|look|open\.mycam|open\.camera)/;
const ALERTS = /\.alert$/;

/**
 * Everything that happened, newest first, searchable. The hash chain is
 * checked each time the log is opened and the result shown plainly.
 */
export function ActivityLog() {
  const list = useSyncExternalStore(subscribeLog, logEntries);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [broken, setBroken] = useState<number | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    verifyLog(list).then((i) => !cancelled && setBroken(i));
    return () => {
      cancelled = true;
    };
  }, [open, list]);

  const rows = useMemo(() => {
    const words = q.trim().toLowerCase();
    return list
      .filter((e) => (filter === 'all' ? true : filter === 'security' ? SECURITY.test(e.k) : filter === 'cameras' ? CAMERAS.test(e.k) : ALERTS.test(e.k)))
      .filter((e) => !words || `${logLabel(e.k)} ${e.d ?? ''} ${e.k}`.toLowerCase().includes(words))
      .slice(-500)
      // Newest first. Wrong passphrases are only written once unlocked, so
      // they can sit after later entries in the chain; show them by time.
      .sort((a, b) => b.t - a.t);
  }, [list, q, filter]);

  return (
    <div className="activity">
      <button type="button" className="link" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {open ? t('Hide the activity log') : t('Activity log ({n})', { n: list.length })}
      </button>
      {open && (
        <>
          <p className={broken === null || broken < 0 ? 'verify' : 'verify is-prelim'}>
            {broken === null || broken < 0 ? <ShieldCheck size={15} aria-hidden="true" /> : <ShieldAlert size={15} aria-hidden="true" />}
            <span>
              {broken === null
                ? t('Checking the log…')
                : broken < 0
                  ? t('Intact: every entry follows from the one before it.')
                  : t('Entry {n} does not follow from the one before it. The log has been changed.', { n: broken + 1 })}
            </span>
          </p>
          <div className="news-filters">
            <div className="segmented small" role="radiogroup" aria-label={t('Show')}>
              {(['all', 'security', 'cameras', 'alerts'] as Filter[]).map((f) => (
                <button key={f} type="button" role="radio" aria-checked={filter === f} onClick={() => setFilter(f)}>
                  {f === 'all' ? t('All') : f === 'security' ? t('Security') : f === 'cameras' ? t('Cameras') : t('Alerts')}
                </button>
              ))}
            </div>
          </div>
          <input className="small-select" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Search the log')} aria-label={t('Search the log')} dir="auto" />
          <ol className="activity-list">
            {rows.map((e: LogEntry) => (
              <li key={e.h} data-kind={ALERTS.test(e.k) || /^(vault\.unlock\.failed|data\.wipe)$/.test(e.k) ? 'alert' : SECURITY.test(e.k) ? 'security' : undefined}>
                <span className="activity-time">{stamp(e.t, Date.now())}</span>
                <span className="activity-what">
                  {logLabel(e.k)}
                  {e.d && (
                    <span className="soft" dir="auto">
                      {' '}
                      · {e.d}
                    </span>
                  )}
                </span>
              </li>
            ))}
          </ol>
          {rows.length === 0 && <p className="empty">{t('Nothing logged matches.')}</p>}
          <div className="form-actions">
            <button
              type="button"
              className="btn small"
              onClick={() => {
                const blob = new Blob([logCsv(list, logLabel)], { type: 'text/csv' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `marsad-activity-${new Date().toISOString().slice(0, 10)}.csv`;
                a.click();
                setTimeout(() => URL.revokeObjectURL(url), 5_000);
                logEvent('log.export', `${list.length}`);
              }}
            >
              <Download size={15} aria-hidden="true" /> {t('Download as a spreadsheet')}
            </button>
          </div>
          <p className="fine tight">
            {tn(list.length, 'The log holds {n} entry, kept encrypted with your other data for 180 days. A downloaded copy is not encrypted.', 'The log holds {n} entries, kept encrypted with your other data for 180 days. A downloaded copy is not encrypted.', { n: list.length })}
          </p>
        </>
      )}
    </div>
  );
}
