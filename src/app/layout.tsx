import type { Metadata } from 'next';
import Link from 'next/link';
import { Inter, JetBrains_Mono } from 'next/font/google';
import { ShieldCheck, Search, Compass } from 'lucide-react';
import { ThemeSwitcher } from '@/components/ThemeSwitcher';
import './globals.css';

const inter = Inter({
  subsets: ['latin'],
  variable: '--font-inter',
  display: 'swap',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  variable: '--font-jetbrains-mono',
  display: 'swap',
});

export const metadata: Metadata = {
  title: {
    default: 'OAuth App Readiness Agent',
    template: '%s · OAuth Readiness Agent',
  },
  description:
    'Evidence-backed OAuth readiness research. Shows Not rated whenever official docs are missing, blocked, or unverified, alongside L1-L4 ladders, deterministic rubric scoring, and read-only probes.',
};

// Zero-flash inline theme initializer (respects localStorage, defaults to system preference)
const THEME_INIT_SCRIPT = `(function(){try{var k='oauth-readiness-theme';var t=localStorage.getItem(k)||'system';var d=t==='dark'||(t==='system'&&window.matchMedia('(prefers-color-scheme: dark)').matches);if(d){document.documentElement.classList.add('dark');}else{document.documentElement.classList.remove('dark');}document.documentElement.dataset.theme=t;}catch(e){}})();`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${inter.variable} ${jetbrainsMono.variable}`}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-screen flex flex-col bg-[#F8FAFC] text-slate-900 antialiased dark:bg-[#090B11] dark:text-slate-100">
        <header className="sticky top-0 z-40 border-b border-slate-200/80 bg-white/85 backdrop-blur-md dark:border-white/10 dark:bg-[#090B11]/85">
          <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
            <Link
              href="/"
              className="group flex min-w-0 items-center gap-2.5 rounded-md focus-visible:outline-offset-4"
            >
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-indigo-600 via-indigo-500 to-cyan-500 text-white shadow-sm shadow-indigo-500/25 ring-1 ring-inset ring-white/20 transition-transform duration-150 ease-out group-hover:scale-[1.05]">
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              </span>
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-sm font-semibold tracking-tight text-slate-900 dark:text-slate-50">
                  OAuth Readiness Agent
                </span>
                <span className="hidden truncate text-[11px] leading-tight text-slate-500 sm:block dark:text-slate-400">
                  OAuth setup &amp; production readiness research
                </span>
              </span>
            </Link>

            <nav aria-label="Primary" className="flex shrink-0 items-center gap-1 sm:gap-2">
              <Link
                href="/#investigate"
                className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium text-slate-600 transition-colors duration-150 hover:bg-indigo-50/70 hover:text-indigo-700 dark:text-slate-300 dark:hover:bg-indigo-500/15 dark:hover:text-indigo-300"
              >
                <Search className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Investigate</span>
              </Link>
              <Link
                href="/#library"
                className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium text-slate-600 transition-colors duration-150 hover:bg-indigo-50/70 hover:text-indigo-700 dark:text-slate-300 dark:hover:bg-indigo-500/15 dark:hover:text-indigo-300"
              >
                <Compass className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Directory</span>
              </Link>
              <ThemeSwitcher />
            </nav>
          </div>
        </header>

        <main className="flex-1">{children}</main>

        <footer className="mt-16 border-t border-slate-200/80 bg-white dark:border-white/10 dark:bg-[#0D1018]">
          <div className="mx-auto flex max-w-7xl flex-col gap-2 px-4 py-6 text-xs text-slate-600 sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8 dark:text-slate-400">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 shrink-0 text-teal-600 dark:text-teal-400" aria-hidden="true" />
              <span>
                <strong className="font-medium text-slate-900 dark:text-slate-100">Security notice:</strong>{' '}
                Zero credentials, client secrets, or OAuth tokens are stored or logged.
              </span>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Findings rely strictly on public documentation and unauthenticated read-only probes.
            </p>
          </div>
        </footer>
      </body>
    </html>
  );
}
