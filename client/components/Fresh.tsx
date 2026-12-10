import type { SourceState } from '../../shared/types';
import { t } from '../lib/i18n';

// The freshness mark: the one detail that repeats wherever data appears.
// Full when the feed is live, half when it has gone stale, empty when it is
// down, dashed while we wait for the first answer.

const LABEL: Record<SourceState, string> = {
  live: 'Live',
  stale: 'Stale',
  down: 'Not answering',
  waiting: 'Waiting for first update',
};

export function Fresh({ state, size = 10 }: { state: SourceState; size?: number }) {
  const r = size / 2 - 1;
  const c = size / 2;
  return (
    <svg
      className={`fresh fresh-${state}`}
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label={t(LABEL[state])}
    >
      {state === 'live' && <circle cx={c} cy={c} r={r} className="fresh-fill" />}
      {state === 'stale' && (
        <>
          <circle cx={c} cy={c} r={r} className="fresh-ring" />
          <path d={`M ${c} ${c - r} A ${r} ${r} 0 0 0 ${c} ${c + r} Z`} className="fresh-fill" />
        </>
      )}
      {state === 'down' && <circle cx={c} cy={c} r={r} className="fresh-ring" />}
      {state === 'waiting' && <circle cx={c} cy={c} r={r} className="fresh-ring fresh-dashed" />}
    </svg>
  );
}

export function freshLabel(state: SourceState): string {
  return t(LABEL[state]);
}
