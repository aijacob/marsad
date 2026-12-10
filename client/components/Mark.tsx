import type { EventLayer, Severity } from '../../shared/types';

// The same shapes the map draws, so a row in a list and a dot on the map are
// recognisably the same thing: a filled dot for earthquakes, a ringed dot
// for fires and storms, an open ring for disaster alerts, a square for
// weather warnings (drawn as areas on the map), and a ring with a centre
// for tsunami bulletins.

export function Mark({ layer, severity }: { layer: EventLayer; severity: Severity }) {
  const cls = `mark sev-${severity}`;
  return (
    <svg className={cls} width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
      {layer === 'earthquakes' && <circle cx="7" cy="7" r="5" className="mark-fill" />}
      {layer === 'events' && (
        <>
          <circle cx="7" cy="7" r="5.5" className="mark-halo" />
          <circle cx="7" cy="7" r="3.5" className="mark-fill" />
        </>
      )}
      {layer === 'alerts' && <circle cx="7" cy="7" r="5" className="mark-ring" />}
      {layer === 'tsunami' && (
        <>
          <circle cx="7" cy="7" r="5.5" className="mark-ring" />
          <circle cx="7" cy="7" r="2.2" className="mark-fill" />
        </>
      )}
      {layer === 'weather' && <rect x="2.5" y="2.5" width="9" height="9" rx="2" className="mark-fill" />}
    </svg>
  );
}
