'use client';

import { useEffect, useRef, useState } from 'react';
import { useSpring } from 'framer-motion';
import { cn } from '@/lib/utils';

export interface RollingNumberProps {
  value: number;
  decimals?: number;
  prefix?: string;
  suffix?: string;
  className?: string;
  highlightOnChange?: boolean;
  duration?: number;
}

/**
 * Spring-animated numeric ticker for live match minutes, scores, xG,
 * and shifting ML win percentages with tabular numeral alignment.
 */
export function RollingNumber({
  value,
  decimals = 0,
  prefix = '',
  suffix = '',
  className,
  highlightOnChange = false,
  duration = 0.55,
}: RollingNumberProps) {
  const safeValue = Number.isFinite(value) ? value : 0;
  const spring = useSpring(safeValue, {
    stiffness: Math.round(140 / Math.max(0.35, duration)),
    damping: 22,
    mass: 0.7,
  });

  const [displayValue, setDisplayValue] = useState<string>(() =>
    safeValue.toFixed(decimals),
  );
  const [flashPulse, setFlashPulse] = useState(false);
  const prevValueRef = useRef<number>(safeValue);

  useEffect(() => {
    const unsubscribe = spring.on('change', (latest) => {
      setDisplayValue(latest.toFixed(decimals));
    });
    return () => unsubscribe();
  }, [spring, decimals]);

  useEffect(() => {
    spring.set(safeValue);
    if (highlightOnChange && prevValueRef.current !== safeValue) {
      setFlashPulse(true);
      const timer = setTimeout(() => setFlashPulse(false), 900);
      prevValueRef.current = safeValue;
      return () => clearTimeout(timer);
    }
    prevValueRef.current = safeValue;
  }, [safeValue, spring, highlightOnChange]);

  return (
    <span
      className={cn(
        'inline-block font-mono tabular-nums transition-colors duration-300',
        flashPulse && 'text-[#00E599] drop-shadow-[0_0_10px_rgba(0,229,153,0.65)]',
        className,
      )}
    >
      {prefix}
      {displayValue}
      {suffix}
    </span>
  );
}
