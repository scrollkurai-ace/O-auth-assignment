'use client';

import { useEffect, useState } from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';
import { cn } from '@/lib/utils';

export type ThemeChoice = 'system' | 'light' | 'dark';

const STORAGE_KEY = 'oauth-readiness-theme';

function applyThemeToDom(choice: ThemeChoice) {
  const root = document.documentElement;
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const useDark = choice === 'dark' || (choice === 'system' && prefersDark);
  root.classList.toggle('dark', useDark);
  root.dataset.theme = choice;
}

const OPTIONS: Array<{ id: ThemeChoice; label: string; Icon: typeof Monitor }> = [
  { id: 'system', label: 'Theme: System', Icon: Monitor },
  { id: 'light', label: 'Theme: Light', Icon: Sun },
  { id: 'dark', label: 'Theme: Dark', Icon: Moon },
];

export function ThemeSwitcher() {
  const [theme, setTheme] = useState<ThemeChoice>('system');
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
    try {
      const saved = localStorage.getItem(STORAGE_KEY) as ThemeChoice | null;
      const initial: ThemeChoice =
        saved === 'light' || saved === 'dark' || saved === 'system' ? saved : 'system';
      setTheme(initial);
      applyThemeToDom(initial);
    } catch {
      applyThemeToDom('system');
    }

    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => {
      try {
        const cur = (localStorage.getItem(STORAGE_KEY) as ThemeChoice | null) ?? 'system';
        if (cur === 'system') applyThemeToDom('system');
      } catch {
        applyThemeToDom('system');
      }
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const selectTheme = (next: ThemeChoice) => {
    setTheme(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // ignore storage quota / privacy mode errors
    }
    applyThemeToDom(next);
  };

  return (
    <div
      role="group"
      aria-label="Color theme"
      className="inline-flex shrink-0 items-center rounded-lg border border-slate-200/80 bg-slate-100/80 p-0.5 dark:border-white/10 dark:bg-[#161B27]"
    >
      {OPTIONS.map(({ id, label, Icon }) => {
        const active = mounted && theme === id;
        return (
          <button
            key={id}
            type="button"
            onClick={() => selectTheme(id)}
            aria-label={label}
            aria-pressed={active}
            title={label}
            className={cn(
              'inline-flex h-6 w-6 items-center justify-center rounded-md transition-all duration-150 cursor-pointer',
              active
                ? 'bg-white text-indigo-600 shadow-xs ring-1 ring-inset ring-slate-200/60 dark:bg-indigo-500/20 dark:text-indigo-300 dark:ring-indigo-400/30'
                : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
            )}
          >
            <Icon className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        );
      })}
    </div>
  );
}
