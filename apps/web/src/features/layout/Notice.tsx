export type NoticeState = { type: 'ok' | 'err'; msg: string } | null;

// Green ok / red error box used by the drawer forms. Errors are announced (role=alert).
export function Notice({ notice, className = 'p-2' }: { notice: NoticeState; className?: string }) {
  if (!notice) return null;
  return (
    <div
      role={notice.type === 'err' ? 'alert' : 'status'}
      className={`${className} rounded-md text-[11px] border ${
        notice.type === 'ok'
          ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
          : 'bg-rose-50 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-300'
      }`}
    >
      {notice.msg}
    </div>
  );
}
