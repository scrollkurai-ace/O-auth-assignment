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
  copiedLabel = 'Copied',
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
      ? 'bg-[#0F172A] text-white border-[#0F172A] hover:bg-slate-800'
      : variant === 'ghost'
        ? 'bg-transparent text-[#475569] border-transparent hover:bg-slate-100 hover:text-[#0F172A]'
        : 'bg-white text-[#0F172A] border-[#E5E7EB] hover:bg-slate-50 hover:border-slate-300';

  const sizeClasses =
    size === 'md' ? 'px-3.5 py-2 text-xs gap-2' : 'px-2.5 py-1.5 text-xs gap-1.5';

  return (
    <button
      type="button"
      onClick={handleCopy}
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-md border font-medium transition-colors cursor-pointer disabled:opacity-50',
        variantClasses,
        sizeClasses,
        status === 'copied' && 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-50',
        status === 'error' && 'border-rose-300 bg-rose-50 text-rose-800',
        className
      )}
      aria-live="polite"
    >
      {status === 'copied' ? (
        <Check className="h-3.5 w-3.5 shrink-0 text-emerald-600" aria-hidden="true" />
      ) : (
        <Copy className="h-3.5 w-3.5 shrink-0 opacity-75" aria-hidden="true" />
      )}
      <span>
        {status === 'copied' ? copiedLabel : status === 'error' ? 'Copy failed' : label}
      </span>
    </button>
  );
}
