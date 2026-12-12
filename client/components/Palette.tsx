import { useEffect, useMemo, useRef, useState } from 'react';
import { Pin, PinOff, Search } from 'lucide-react';
import { t } from '../lib/i18n';
import { normArabic } from '../lib/assistant/intents';

export interface Command {
  id: string;
  label: string;
  group: string;
  hint?: string;
  run(): void;
  /** a second action on the row, also on Shift Enter: pinning a camera */
  secondary?: { label: string; on: boolean; disabled?: boolean; run(): void };
}

// A keyboard-first way to get anywhere: places, cameras, saved areas,
// layers, the latest serious event. Opened with Ctrl K, Cmd K or the slash key.
export function Palette({
  commands,
  onClose,
  initial = '',
  search,
  searchNote,
}: {
  commands: Command[];
  onClose(): void;
  initial?: string;
  /** results worked out per query, such as cameras, added below the fixed ones */
  search?: (q: string) => Command[];
  /** shown when the query is long enough to search but there is nothing to search yet */
  searchNote?: string;
}) {
  const [q, setQ] = useState(initial);
  const [active, setActive] = useState(0);
  const list = useRef<HTMLUListElement>(null);

  const results = useMemo(() => {
    const needle = normArabic(q.trim().toLowerCase());
    if (!needle) return commands.slice(0, 40);
    const words = needle.split(/\s+/);
    const fixed = commands
      .filter((c) => {
        const hay = normArabic(`${c.label} ${c.group} ${c.hint ?? ''}`.toLowerCase());
        return words.every((w) => hay.includes(w));
      })
      .sort((a, b) => Number(!normArabic(a.label.toLowerCase()).startsWith(needle)) - Number(!normArabic(b.label.toLowerCase()).startsWith(needle)));
    // The best few fixed matches first (a city, a layer), then cameras.
    const extra = needle.length >= 2 && search ? search(q) : [];
    return [...fixed.slice(0, 6), ...extra, ...fixed.slice(6)].slice(0, 40);
  }, [q, commands, search]);

  useEffect(() => setActive(0), [q]);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const pick = (c?: Command) => {
    if (!c) return;
    onClose();
    c.run();
  };
  // The second action keeps the palette open, so several cameras can be pinned in a row.
  const second = (c?: Command) => {
    if (!c?.secondary || c.secondary.disabled) return;
    c.secondary.run();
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
            placeholder={t('Go to a place, camera, area or layer')}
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
                if (e.shiftKey) second(results[active]);
                else pick(results[active]);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              }
            }}
          />
          <kbd>Esc</kbd>
        </div>
        {results.length === 0 ? (
          <p className="empty">{searchNote && q.trim().length >= 2 ? searchNote : t('Nothing matches “{q}”. Try a city name or a layer.', { q })}</p>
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
                <span dir="auto">{c.label}</span>
                <span className="soft">{c.hint ?? c.group}</span>
                {c.secondary && (
                  <button
                    type="button"
                    className={`icon-btn tiny ${c.secondary.on ? 'is-on' : ''}`}
                    aria-pressed={c.secondary.on}
                    disabled={c.secondary.disabled}
                    aria-label={c.secondary.label}
                    title={`${c.secondary.label} (Shift Enter)`}
                    tabIndex={-1}
                    onClick={(e) => {
                      e.stopPropagation();
                      second(c);
                    }}
                  >
                    {c.secondary.on ? <PinOff size={13} aria-hidden="true" /> : <Pin size={13} aria-hidden="true" />}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
