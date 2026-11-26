import { useEffect, useState } from 'react';
import { demoPosition } from '../chart/demoPosition';
import type { ChartPosition } from '../chart/position';

export function useDemoPosition(enabled: boolean) {
  const [position, setPosition] = useState<ChartPosition>();

  useEffect(() => {
    if (!enabled) return;
    const start = performance.now();
    const update = () => setPosition(demoPosition(performance.now() - start, Date.now()));
    const first = window.setTimeout(update, 0);
    const timer = window.setInterval(update, 1000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
      setPosition(undefined);
    };
  }, [enabled]);

  return position;
}
