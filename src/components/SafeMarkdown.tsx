'use client';

import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeSanitize from 'rehype-sanitize';
import { safeUrl } from '@/lib/utils';

interface SafeMarkdownProps {
  content: string;
  className?: string;
}

/**
 * Renders markdown safely via react-markdown + remark-gfm + rehype-sanitize.
 * Every link is additionally validated with safeUrl() to block non-http(s) protocols.
 */
export function SafeMarkdown({ content, className }: SafeMarkdownProps) {
  return (
    <div className={className}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeSanitize]}
        components={{
          a: ({ href, children }) => {
            const safe = safeUrl(href);
            if (!safe) {
              return <span className="underline decoration-dotted">{children}</span>;
            }
            return (
              <a
                href={safe}
                target="_blank"
                rel="noopener noreferrer"
                className="text-blue-700 underline decoration-blue-300 underline-offset-2 hover:text-blue-900"
              >
                {children}
              </a>
            );
          },
          code: ({ children, className: codeClassName }) => {
            const isBlock = Boolean(codeClassName);
            if (isBlock) {
              return (
                <code className="block overflow-x-auto rounded-md bg-slate-900 p-3 font-mono text-xs text-slate-100">
                  {children}
                </code>
              );
            }
            return (
              <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[0.88em] text-[#0F172A]">
                {children}
              </code>
            );
          },
          p: ({ children }) => <p className="mb-2 last:mb-0 leading-relaxed">{children}</p>,
          ul: ({ children }) => <ul className="mb-2 list-disc pl-5 space-y-1">{children}</ul>,
          ol: ({ children }) => <ol className="mb-2 list-decimal pl-5 space-y-1">{children}</ol>,
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
