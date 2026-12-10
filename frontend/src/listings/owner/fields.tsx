import type { ReactNode } from 'react'

/** 등록자 화면 입력칸 공통 모양. DESIGN.md의 입력칸처럼 얇은 테두리와 44px 높이를 쓴다. */
export const inputClass = 'h-11 w-full rounded-sm border border-input bg-background px-3.5 text-body outline-none transition-colors placeholder:text-muted-foreground/70 focus-visible:border-ring focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-ring/30 disabled:opacity-50'

type FieldProps = { label: string; htmlFor: string; hint?: string; required?: boolean; children: ReactNode }

export function Field({ label, htmlFor, hint, required, children }: FieldProps) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={htmlFor} className="block text-caption font-semibold">
        {label}{required && <span className="ml-1 font-normal text-muted-foreground">공개 필수</span>}
      </label>
      {children}
      {hint && <p id={`${htmlFor}-hint`} className="text-fine text-muted-foreground">{hint}</p>}
    </div>
  )
}
