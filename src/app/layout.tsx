import type { Metadata } from 'next';
import Link from 'next/link';
import { Inter, JetBrains_Mono } from 'next/font/google';
import { ShieldCheck, Search, Compass } from 'lucide-react';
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
    'Zero-guesswork OAuth readiness research & verification. Evidence-backed setup guides, L1–L4 readiness ladders, deterministic difficulty scoring, and live read-only probes.',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${inter.variable} ${jetbrainsMono.variable}`}>
      <body className="min-h-screen flex flex-col bg-[#FAFAFB] text-[#0F172A] antialiased">
        <header className="sticky top-0 z-40 border-b border-[#E5E7EB]/90 bg-white/90 backdrop-blur-md">
          <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
            <Link
              href="/"
              className="group flex min-w-0 items-center gap-2.5 rounded-md focus-visible:outline-offset-4"
            >
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#0F172A] text-white shadow-xs transition-transform group-hover:scale-[1.03]">
                <ShieldCheck className="h-4.5 w-4.5" aria-hidden="true" />
              </span>
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-sm font-semibold tracking-tight text-[#0F172A]">
                  OAuth Readiness Agent
                </span>
                <span className="hidden truncate text-[11px] leading-tight text-[#475569] sm:block">
                  Zero-guesswork OAuth readiness research &amp; verification
                </span>
              </span>
            </Link>

            <nav aria-label="Primary" className="flex shrink-0 items-center gap-1 sm:gap-2">
              <Link
                href="/#investigate"
                className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium text-[#475569] transition-colors hover:bg-slate-100 hover:text-[#0F172A]"
              >
                <Search className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Investigate</span>
              </Link>
              <Link
                href="/#library"
                className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium text-[#475569] transition-colors hover:bg-slate-100 hover:text-[#0F172A]"
              >
                <Compass className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Directory</span>
              </Link>
            </nav>
          </div>
        </header>

        <main className="flex-1">{children}</main>

        <footer className="mt-16 border-t border-[#E5E7EB] bg-white">
          <div className="mx-auto flex max-w-7xl flex-col gap-2 px-4 py-6 text-xs text-[#475569] sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />
              <span>
                <strong className="font-medium text-[#0F172A]">Security notice:</strong> Zero
                credentials, client secrets, or OAuth tokens are stored or logged.
              </span>
            </div>
            <p className="text-[11px] text-slate-500">
              All findings rely on public documentation and unauthenticated read-only probes.
            </p>
          </div>
        </footer>
      </body>
    </html>
  );
}
