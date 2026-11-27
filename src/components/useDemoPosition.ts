import { useEffect, useRef, useState } from 'react';
import { advanceDemoPosition, demoPosition } from '../chart/demoPosition';
import type { ChartPosition } from '../chart/position';
import type { WaypointPosition } from '../chart/waypoints';

export function useDemoPosition(enabled: boolean, target: WaypointPosition | undefined) {
  const [position, setPosition] = useState<ChartPosition>();
  const targetRef = useRef(target);

  useEffect(() => {
    targetRef.current = target;
  }, [target]);

  useEffect(() => {
    if (!enabled) return;
    const start = performance.now();
    let last = start;
    let current: ChartPosition | undefined;
    let steering = false;
    let elapsed = 0;
    const update = () => {
      const now = performance.now();
      const timestamp = Date.now();
      const target = targetRef.current;
      if (!current) current = demoPosition(now - start, timestamp);
      if (target) steering = true;
      if (steering) {
        let remaining = Math.min(Math.max(0, (now - last) / 1000), 5);
        while (remaining > 0) {
          const step = Math.min(remaining, 1);
          elapsed += step;
          current = advanceDemoPosition(current, target, step, elapsed, timestamp);
          remaining -= step;
        }
      } else {
        current = demoPosition(now - start, timestamp);
      }
      last = now;
      setPosition(current);
    };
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
