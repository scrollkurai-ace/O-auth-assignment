'use client';

import { useState, useCallback } from 'react';
import { Check, Copy } from 'lucide-react';
import { cn } from '@/lib/utils';

interface CopyButtonProps {
  getText: () => string;
  label: string;
  copiedLabel?: string;
  variant?: 'primary' | 'secondary' | 'ghost';
  size?: 'sm' | 'md';
  className?: string;
  onCopied?: () => void;
}

export function CopyButton({
  getText,
  label,
  copiedLabel = 'Copied!',
  variant = 'secondary',
  size = 'sm',
  className,
  onCopied,
}: CopyButtonProps) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'error'>('idle');

  const handleCopy = useCallback(async () => {
    try {
      const text = getText();
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setStatus('copied');
      onCopied?.();
      window.setTimeout(() => setStatus('idle'), 2000);
    } catch {
      setStatus('error');
      window.setTimeout(() => setStatus('idle'), 2000);
    }
  }, [getText, onCopied]);

  const variantClasses =
    variant === 'primary'
      ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs shadow-indigo-600/20 hover:bg-indigo-700 active:scale-[0.99] dark:bg-indigo-500 dark:border-indigo-500 dark:hover:bg-indigo-400'
      : variant === 'ghost'
        ? 'bg-transparent text-slate-600 border-transparent hover:bg-indigo-50/70 hover:text-indigo-700 dark:text-slate-300 dark:hover:bg-indigo-500/15 dark:hover:text-indigo-300'
        : 'bg-white text-slate-800 border-slate-200/80 shadow-2xs hover:border-indigo-300 hover:bg-indigo-50/60 hover:text-indigo-700 active:scale-[0.99] dark:bg-[#161B27] dark:text-slate-100 dark:border-white/10 dark:hover:border-indigo-500/40 dark:hover:bg-indigo-500/15 dark:hover:text-indigo-300';

  const sizeClasses =
    size === 'md' ? 'px-3.5 py-2 text-xs gap-2' : 'px-2.5 py-1.5 text-xs gap-1.5';

  return (
    <button
      type="button"
      onClick={handleCopy}
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-md border font-medium transition-transform duration-150 ease-out cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/60 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-[#090B11] print:hidden',
        variantClasses,
        sizeClasses,
        status === 'copied' &&
          'border-emerald-300 bg-emerald-50 text-emerald-700 hover:bg-emerald-50 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-300 dark:hover:bg-emerald-500/15',
        status === 'error' &&
          'border-rose-300 bg-rose-50 text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300',
        className
      )}
      aria-live="polite"
    >
      {status === 'copied' ? (
        <Check className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
      ) : (
        <Copy className="h-3.5 w-3.5 shrink-0 opacity-75" aria-hidden="true" />
      )}
      <span>
        {status === 'copied' ? copiedLabel : status === 'error' ? 'Copy failed' : label}
      </span>
    </button>
  );
}
