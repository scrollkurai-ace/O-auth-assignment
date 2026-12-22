export default function Loading() {
  return (
    <div className="mx-auto max-w-7xl space-y-8 px-4 py-8 sm:px-6 lg:px-8" aria-busy="true" aria-label="Loading page">
      {/* Hero Skeleton */}
      <div className="rounded-2xl border border-slate-200/80 bg-white p-6 sm:p-8 dark:border-white/10 dark:bg-[#11141D]">
        <div className="h-5 w-52 animate-pulse rounded-full bg-slate-200/80 dark:bg-white/10" />
        <div className="mt-4 h-9 w-3/4 max-w-xl animate-pulse rounded-lg bg-slate-200/80 dark:bg-white/10" />
        <div className="mt-3 h-4 w-2/3 max-w-lg animate-pulse rounded bg-slate-100 dark:bg-white/5" />
        <div className="mt-6 flex flex-col gap-2.5 sm:flex-row">
          <div className="h-11 flex-1 animate-pulse rounded-xl bg-slate-100 dark:bg-white/5" />
          <div className="h-11 w-full sm:w-32 animate-pulse rounded-xl bg-indigo-100 dark:bg-indigo-500/20" />
        </div>
      </div>

      {/* 5 Demo Card Skeletons */}
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
        {Array.from({ length: 5 }).map((_, i) => (
          <div
            key={i}
            className="h-44 animate-pulse rounded-xl border border-slate-200/80 bg-white p-4 dark:border-white/10 dark:bg-[#11141D]"
          >
            <div className="flex justify-between">
              <div className="h-4 w-24 rounded-full bg-slate-100 dark:bg-white/10" />
              <div className="h-4 w-4 rounded bg-slate-100 dark:bg-white/5" />
            </div>
            <div className="mt-4 flex items-center gap-2">
              <div className="h-7 w-7 rounded-lg bg-slate-200/70 dark:bg-white/10" />
              <div className="h-4 w-20 rounded bg-slate-200/70 dark:bg-white/10" />
            </div>
            <div className="mt-3 h-3 w-full rounded bg-slate-100 dark:bg-white/5" />
            <div className="mt-2 h-3 w-4/5 rounded bg-slate-100 dark:bg-white/5" />
          </div>
        ))}
      </div>

      {/* Directory Skeleton */}
      <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-white dark:border-white/10 dark:bg-[#11141D]">
        <div className="h-10 border-b border-slate-200/80 bg-slate-50 dark:border-white/10 dark:bg-[#161B27]" />
        {Array.from({ length: 6 }).map((_, i) => (
          <div
            key={i}
            className="flex items-center gap-4 border-b border-slate-100 px-4 py-3 last:border-b-0 dark:border-white/5"
          >
            <div className="h-7 w-7 shrink-0 animate-pulse rounded-md bg-slate-100 dark:bg-white/10" />
            <div className="h-3.5 w-32 animate-pulse rounded bg-slate-200/70 dark:bg-white/10" />
            <div className="hidden h-3.5 w-24 animate-pulse rounded bg-slate-100 sm:block dark:bg-white/5" />
            <div className="ml-auto h-7 w-16 animate-pulse rounded-md bg-slate-100 dark:bg-white/10" />
          </div>
        ))}
      </div>
    </div>
  );
}
