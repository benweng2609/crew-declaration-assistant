import { useCallback, useRef, useState } from 'react'
import { UploadCloud } from 'lucide-react'
import { cn } from '@/lib/utils'

interface FileDropProps {
  accept: string
  multiple?: boolean
  onFiles: (files: File[]) => void
  title: string
  hint?: string
  compact?: boolean
}

export function FileDrop({ accept, multiple = true, onFiles, title, hint, compact }: FileDropProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)

  const handle = useCallback(
    (list: FileList | null) => {
      if (!list || list.length === 0) return
      onFiles(Array.from(list))
    },
    [onFiles],
  )

  return (
    <button
      type="button"
      onClick={() => inputRef.current?.click()}
      onDragOver={(e) => {
        e.preventDefault()
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault()
        setOver(false)
        handle(e.dataTransfer.files)
      }}
      className={cn(
        'group flex w-full cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-input bg-card text-center transition-colors duration-150',
        'hover:border-primary hover:bg-accent/40 focus-visible:border-primary',
        over && 'border-primary bg-accent',
        compact ? 'px-4 py-5' : 'px-6 py-10',
      )}
    >
      <UploadCloud className={cn('text-muted-foreground transition-colors group-hover:text-primary', compact ? 'h-5 w-5' : 'h-7 w-7')} />
      <span className="text-sm font-medium">{title}</span>
      {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        multiple={multiple}
        className="hidden"
        onChange={(e) => {
          handle(e.target.files)
          e.target.value = ''
        }}
      />
    </button>
  )
}
