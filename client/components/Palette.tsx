import { useEffect, useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { t } from '../lib/i18n';
import { normArabic } from '../lib/assistant/intents';

export interface Command {
  id: string;
  label: string;
  group: string;
  hint?: string;
  run(): void;
}

// A keyboard-first way to get anywhere: places, saved areas, layers, the
// latest serious event. Opened with Ctrl K, Cmd K or the slash key.
export function Palette({ commands, onClose }: { commands: Command[]; onClose(): void }) {
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const list = useRef<HTMLUListElement>(null);

  const results = useMemo(() => {
    const needle = normArabic(q.trim().toLowerCase());
    if (!needle) return commands.slice(0, 40);
    const words = needle.split(/\s+/);
    return commands
      .filter((c) => {
        const hay = normArabic(`${c.label} ${c.group} ${c.hint ?? ''}`.toLowerCase());
        return words.every((w) => hay.includes(w));
      })
      .sort((a, b) => Number(!normArabic(a.label.toLowerCase()).startsWith(needle)) - Number(!normArabic(b.label.toLowerCase()).startsWith(needle)))
      .slice(0, 40);
  }, [q, commands]);

  useEffect(() => setActive(0), [q]);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const pick = (c?: Command) => {
    if (!c) return;
    onClose();
    c.run();
  };

  return (
    <div className="scrim" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="palette" role="dialog" aria-modal="true" aria-label={t('Go to')}>
        <div className="palette-input">
          <Search size={18} aria-hidden="true" />
          <input
            autoFocus
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={results[active] ? `cmd-${results[active].id}` : undefined}
            placeholder={t('Go to a place, area or layer')}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActive((i) => Math.min(results.length - 1, i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActive((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                pick(results[active]);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              }
            }}
          />
          <kbd>Esc</kbd>
        </div>
        {results.length === 0 ? (
          <p className="empty">{t('Nothing matches “{q}”. Try a city name or a layer.', { q })}</p>
        ) : (
          <ul id="palette-list" ref={list} role="listbox">
            {results.map((c, i) => (
              <li
                key={c.id}
                id={`cmd-${c.id}`}
                role="option"
                aria-selected={i === active}
                onPointerMove={() => setActive(i)}
                onClick={() => pick(c)}
              >
                <span>{c.label}</span>
                <span className="soft">{c.hint ?? c.group}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
