'use client';
import { useCallback, useEffect, useRef, useState } from 'react';

export type FilterChipOption<Value extends string> = {
  value: Value;
  label: string;
  count?: number;
  indicatorTone?: 'warning' | 'danger';
};

export function FilterChipRow<Value extends string>({
  label,
  className,
  chipClassName,
  options,
  value,
  onChange,
}: {
  label: string;
  className: string;
  chipClassName: string;
  options: readonly FilterChipOption<Value>[];
  value: Value;
  onChange: (value: Value) => void;
}) {
  const row = useRef<HTMLDivElement>(null);
  const items = useRef<HTMLDivElement>(null);
  const revealFrame = useRef(0);
  const [fade, setFade] = useState({ left: false, right: false });

  const updateFade = useCallback(() => {
    const el = row.current;
    if (!el) return;
    const left = el.scrollLeft > 2;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setFade((previous) => (previous.left === left && previous.right === right ? previous : { left, right }));
  }, []);

  useEffect(() => {
    const el = row.current;
    const content = items.current;
    if (!el || !content) return;
    const frame = requestAnimationFrame(updateFade);
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateFade) : null;
    observer?.observe(el);
    observer?.observe(content);
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(revealFrame.current);
      observer?.disconnect();
    };
  }, [updateFade]);

  const reveal = (chip: HTMLButtonElement, behavior: ScrollBehavior) => {
    const el = row.current;
    if (!el || el.scrollWidth <= el.clientWidth) return;
    const viewport = el.getBoundingClientRect();
    const bounds = chip.getBoundingClientRect();
    const padding = getComputedStyle(el);
    const left = bounds.left - viewport.left - parseFloat(padding.scrollPaddingLeft);
    const right = bounds.right - viewport.right + parseFloat(padding.scrollPaddingRight);
    const offset = left < 0 ? left : Math.max(0, right);
    if (offset) el.scrollBy({ left: offset, behavior });
  };

  return (
    <div
      ref={row}
      className={`filter-chip-row ${className}`}
      role="group"
      aria-label={label}
      data-fade-left={fade.left ? '' : undefined}
      data-fade-right={fade.right ? '' : undefined}
      onScroll={updateFade}
    >
      <div ref={items} className="filter-chip-row-items">
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            className={chipClassName}
            aria-pressed={option.value === value}
            onFocus={(event) => {
              if (event.currentTarget.matches(':focus-visible')) reveal(event.currentTarget, 'auto');
            }}
            onClick={(event) => {
              const chip = event.currentTarget;
              onChange(option.value);
              const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
              cancelAnimationFrame(revealFrame.current);
              revealFrame.current = requestAnimationFrame(() => reveal(chip, reduced ? 'auto' : 'smooth'));
            }}
          >
            {option.indicatorTone && (
              <span className={`filter-chip-dot is-${option.indicatorTone}`} aria-hidden="true" />
            )}
            <span>{option.label}</span>
            {typeof option.count === 'number' && (
              <span className="filter-chip-count">{option.count.toLocaleString('id-ID')}</span>
            )}
          </button>
        ))}
      </div>
    </div>
  );
}
