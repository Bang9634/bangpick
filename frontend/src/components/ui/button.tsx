import { Button as ButtonPrimitive } from "@base-ui/react/button"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"

/**
 * DESIGN.md의 버튼 문법을 따른다. 행동을 이끄는 버튼은 알약 모양(default·outline), 화면 안의 보조 조작은
 * 작은 사각형(secondary·ghost·destructive)이다. 누를 때는 그림자나 색 대신 살짝 줄어드는 것으로 표시한다.
 */
const baseButtonVariants = cva(
  "group/button inline-flex shrink-0 items-center justify-center gap-1.5 border border-transparent bg-clip-padding font-normal whitespace-nowrap transition-[transform,background-color,color,border-color] duration-150 select-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring active:not-aria-[haspopup]:scale-95 disabled:pointer-events-none disabled:opacity-40 aria-invalid:border-destructive [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "rounded-full bg-primary text-primary-foreground hover:bg-[color-mix(in_oklch,var(--primary),black_8%)]",
        outline: "rounded-full border-primary bg-transparent text-link hover:bg-primary/5 dark:border-link",
        secondary: "rounded-sm bg-secondary text-secondary-foreground hover:bg-[color-mix(in_oklch,var(--secondary),var(--foreground)_6%)]",
        ghost: "rounded-sm text-link hover:bg-muted",
        destructive: "rounded-sm bg-destructive/10 text-destructive hover:bg-destructive/15",
        link: "rounded-xs px-0 text-link underline-offset-4 hover:underline",
      },
      size: {
        default: "h-11 px-5.5 text-body",
        sm: "h-8 px-3.5 text-caption",
        lg: "h-12 px-7 text-body",
        icon: "size-11 rounded-full",
        "icon-sm": "size-8 rounded-full",
      },
    },
    compoundVariants: [
      // 링크 모양은 높이를 맞추지 않고 글자처럼 둔다.
      { variant: "link", className: "h-auto px-0" },
    ],
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

/** 링크에 직접 쓸 때도 기본 클래스(border-transparent 등)와 변형 클래스의 충돌을 정리해 돌려준다. */
const buttonVariants = (props?: Parameters<typeof baseButtonVariants>[0]) => cn(baseButtonVariants(props))

function Button({
  className,
  variant = "default",
  size = "default",
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof baseButtonVariants>) {
  return (
    <ButtonPrimitive
      data-slot="button"
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }
