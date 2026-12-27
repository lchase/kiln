import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

const alertVariants = cva(
  "relative grid w-full gap-y-0.5 rounded-lg border bg-card px-4 py-3 text-sm",
  {
    variants: {
      variant: {
        default: "text-card-foreground",
        changes: "border-changes/40 *:data-[slot=alert-title]:text-changes",
        human: "border-human/40 *:data-[slot=alert-title]:text-human",
        destructive:
          "border-destructive/40 *:data-[slot=alert-title]:text-destructive",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function Alert({
  className,
  variant,
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof alertVariants>) {
  return (
    <div
      data-slot="alert"
      role="alert"
      className={cn(alertVariants({ variant }), className)}
      {...props}
    />
  )
}

function AlertTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-title"
      className={cn("min-h-4 font-semibold", className)}
      {...props}
    />
  )
}

function AlertDescription({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-description"
      className={cn(
        "min-w-0 text-sm leading-relaxed wrap-anywhere whitespace-pre-line",
        className
      )}
      {...props}
    />
  )
}

export { Alert, AlertTitle, AlertDescription }
