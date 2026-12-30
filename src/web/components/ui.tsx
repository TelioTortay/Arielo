// Éléments des réglages, repris de Lioro : interrupteur, menu, champ numérique ou texte, ligne et groupe.

import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';

export function Toggle({ on, onChange, disabled, title }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean; title?: string }) {
  return (
    <button class={`toggle ${on ? 'on' : ''}`} role="switch" aria-checked={on} disabled={disabled} title={title} onClick={() => onChange(!on)}>
      <i />
    </button>
  );
}

export function Select<T extends string | number | null>({
  value,
  options,
  onChange,
  disabled,
  wide,
}: {
  value: T;
  options: { value: T; label: string; disabled?: boolean }[];
  onChange: (v: T) => void;
  disabled?: boolean;
  wide?: boolean;
}) {
  const idx = options.findIndex((o) => o.value === value);
  return (
    <span class={`select ${wide ? 'wide' : ''}`}>
      <select
        disabled={disabled}
        value={String(idx)}
        onChange={(e) => {
          const el = e.target as HTMLSelectElement;
          onChange(options[Number(el.value)].value);
          // sélection contrôlée : si la valeur n'a pas changé (choix annulé), le menu revient à l'état réel
          el.value = String(idx);
        }}
      >
        {idx < 0 && <option value="-1">—</option>}
        {options.map((o, i) => (
          <option value={String(i)} disabled={o.disabled} key={i}>
            {o.label}
          </option>
        ))}
      </select>
      <svg viewBox="0 0 10 14" width="8" height="12" aria-hidden="true">
        <path d="M2 5l3-3 3 3M2 9l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </span>
  );
}

/** Champ numérique validé à la sortie du champ (ou Entrée) : pas de changement de réglage à chaque touche. */
export function NumberInput({ value, onChange, min, max, step = 1, width = 64, suffix }: { value: number; onChange: (v: number) => void; min?: number; max?: number; step?: number; width?: number; suffix?: string }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const clamp = (v: number) => Math.min(max ?? Infinity, Math.max(min ?? -Infinity, v));
  const commit = () => {
    let v = Number(text.replace(',', '.'));
    if (!isFinite(v) || text.trim() === '') v = value;
    v = clamp(v);
    setText(String(v));
    if (v !== value) onChange(v);
  };
  return (
    <span class="num-input">
      <input
        type="text"
        inputMode="decimal"
        style={{ width: `${width}px` }}
        value={text}
        onInput={(e) => setText((e.target as HTMLInputElement).value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            const v = +clamp(Number(text) + (e.key === 'ArrowUp' ? step : -step)).toFixed(3);
            setText(String(v));
            onChange(v);
          }
        }}
      />
      {suffix && <span class="muted">{suffix}</span>}
    </span>
  );
}

/** Champ texte validé à la sortie du champ (ou Entrée), refusé (rouge, ancienne valeur gardée) si invalide. */
export function TextInput({ value, onChange, valid, format, placeholder, width = 160, mono }: { value: string; onChange: (v: string) => void; valid?: (v: string) => boolean; format?: (v: string) => string; placeholder?: string; width?: number; mono?: boolean }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const ok = !valid || valid(text.trim());
  const commit = () => {
    if (!ok) return;
    // mise en forme de la saisie (ex. « 1:0:0:0 » -> « 01:00:00:00 »), affichée aussitôt
    const v = format ? format(text.trim()) : text.trim();
    if (v !== text) setText(v);
    if (v !== value) onChange(v);
  };
  return (
    <input
      class={`${mono ? 'mono' : ''} ${ok ? '' : 'invalid'}`}
      style={{ width: `${width}px` }}
      value={text}
      placeholder={placeholder}
      onInput={(e) => setText((e.target as HTMLInputElement).value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') setText(value);
      }}
    />
  );
}

export function Row({ label, hint, children }: { label: ComponentChildren; hint?: ComponentChildren; children?: ComponentChildren }) {
  return (
    <div class="set-row">
      <div class="set-label">
        {label}
        {hint && <small>{hint}</small>}
      </div>
      <div class="set-control">{children}</div>
    </div>
  );
}

export function Group({ title, children, aside }: { title?: string; children: ComponentChildren; aside?: ComponentChildren }) {
  return (
    <section class="set-group">
      {(title || aside) && (
        <header>
          {title && <h3>{title}</h3>}
          {aside}
        </header>
      )}
      <div class="set-card">{children}</div>
    </section>
  );
}
