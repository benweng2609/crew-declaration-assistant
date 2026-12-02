import { cn } from '@/lib/utils'

type Tone = 'success' | 'warning' | 'danger' | 'muted' | 'accent'

const TONE_CLASS: Record<Tone, string> = {
  success: 'bg-success-soft text-success',
  warning: 'bg-warning-soft text-warning',
  danger: 'bg-danger-soft text-danger',
  muted: 'bg-muted text-muted-foreground',
  accent: 'bg-accent text-accent-foreground',
}

export function StatusChip({ tone = 'muted', children, className }: { tone?: Tone; children: React.ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-0.5 font-mono text-[11px] font-medium tracking-tight',
        TONE_CLASS[tone],
        className,
      )}
    >
      {children}
    </span>
  )
}
