import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Motion helpers: things leave the screen as smoothly as they arrive.
 * With "reduce motion" switched on in the system, everything closes at once (and CSS turns animations off).
 */
export const LEAVE_MS = 200;
export const reduceMotion = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * A window that plays its closing animation before it goes: `closing` adds the class, `close` removes it after.
 * Calling `close` again while it closes does nothing.
 */
export function useClosing(onClose: () => void, ms = LEAVE_MS): [boolean, () => void] {
  const [closing, setClosing] = useState(false);
  const timer = useRef(0);
  const cb = useRef(onClose);
  cb.current = onClose;
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const close = useCallback(() => {
    if (timer.current) return;
    if (reduceMotion()) { cb.current(); return; }
    setClosing(true);
    timer.current = window.setTimeout(() => cb.current(), ms);
  }, [ms]);
  return [closing, close];
}

/** Keeps the last value on screen for `ms` after it is gone, so it can animate out. */
export function usePresence<T>(value: T | null | undefined, ms = LEAVE_MS): { shown: T | null; leaving: boolean } {
  const [last, setLast] = useState<T | null>(value ?? null);
  useEffect(() => {
    if (value !== null && value !== undefined) { setLast(value); return; }
    if (reduceMotion()) { setLast(null); return; }
    const id = window.setTimeout(() => setLast(null), ms);
    return () => window.clearTimeout(id);
  }, [value, ms]);
  const here = value !== null && value !== undefined;
  return { shown: here ? value : last, leaving: !here && last !== null };
}
