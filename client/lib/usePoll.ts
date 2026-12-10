import { useEffect, useRef, useState } from 'react';

export interface Polled<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
}

/**
 * Fetch now, then again every `every` ms while the tab is visible. A hidden
 * tab stops polling and refreshes once when it comes back, so a forgotten
 * background tab costs nothing.
 */
export function usePoll<T>(
  fetcher: (signal: AbortSignal) => Promise<T>,
  every: number,
  enabled = true,
  key: unknown = null,
): Polled<T> {
  const [state, setState] = useState<Polled<T>>({ data: null, error: null, loading: enabled });
  const fn = useRef(fetcher);
  fn.current = fetcher;

  useEffect(() => {
    if (!enabled) {
      setState((s) => ({ ...s, loading: false }));
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let ctrl: AbortController | undefined;
    let stopped = false;

    const run = async () => {
      clearTimeout(timer);
      if (stopped) return;
      if (document.visibilityState === 'hidden') return;
      ctrl?.abort();
      ctrl = new AbortController();
      setState((s) => ({ ...s, loading: true }));
      let next = every;
      try {
        const data = await fn.current(ctrl.signal);
        if (!stopped) setState({ data, error: null, loading: false });
        // A server that has just started may not have this feed yet. Ask
        // again soon rather than waiting a full interval with nothing shown.
        const src = (data as { source?: { state?: string } } | null)?.source;
        if (src?.state === 'waiting') next = Math.min(every, 15_000);
      } catch (err) {
        if ((err as Error).name === 'AbortError' || stopped) return;
        setState((s) => ({ ...s, error: (err as Error).message, loading: false }));
        next = Math.min(every, 60_000);
      }
      if (!stopped) timer = setTimeout(run, next);
    };

    const onVisible = () => {
      if (document.visibilityState === 'visible') run();
      else clearTimeout(timer);
    };

    run();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      clearTimeout(timer);
      ctrl?.abort();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [every, enabled, key]);

  return state;
}
