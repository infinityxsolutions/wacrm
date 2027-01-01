// ============================================================
// Tremor DonutChart [v1.0.0] — vendored from tremorlabs/tremor,
// trimmed to what this project's dashboard needs (no "variant:
// pie" prop, no legend slider — this project's donuts are small
// cards with a simple side legend).
//
// Same local adaptations as bar-chart.tsx in this folder:
//   1. `cx` aliases our own `cn` from `@/lib/utils`.
//   2. Colors come from this project's `chart-colors.ts`, already
//      vendored alongside this file.
//
// License: Apache 2.0 (Tremor).
// Source: https://github.com/tremorlabs/tremor/blob/main/src/components/DonutChart/DonutChart.tsx
// ============================================================

"use client"

import Link from "next/link"
import React from "react"
import {
  Cell,
  Pie,
  PieChart as RechartsPieChart,
  ResponsiveContainer,
  Tooltip,
} from "recharts"

import { cn as cx } from "@/lib/utils"
import {
  AvailableChartColors,
  type AvailableChartColorsKeys,
  getColorClassName,
} from "./chart-colors"

interface DonutChartTooltipProps {
  active: boolean | undefined
  payload: {
    name: string
    value: number
    payload: { fill: string }
  }[]
  valueFormatter: (value: number) => string
}

function DonutChartTooltip({ active, payload, valueFormatter }: DonutChartTooltipProps) {
  if (!active || !payload?.length) return null
  const item = payload[0]
  return (
    <div className="rounded-md border border-border bg-popover px-3 py-2 text-sm shadow-md">
      <div className="flex items-center gap-2">
        <span className={cx("size-2 shrink-0 rounded-full", item.payload.fill)} />
        <span className="font-medium text-popover-foreground">{item.name}</span>
      </div>
      <p className="mt-0.5 font-semibold text-popover-foreground tabular-nums">
        {valueFormatter(item.value)}
      </p>
    </div>
  )
}

export interface DonutChartDatum {
  [key: string]: string | number
}

export interface DonutChartProps extends React.HTMLAttributes<HTMLDivElement> {
  data: DonutChartDatum[]
  category?: string
  index?: string
  colors?: AvailableChartColorsKeys[]
  valueFormatter?: (value: number) => string
  /** Pixel size of the inner cutout — bigger = thinner ring. Default 60 (of 100 outer). */
  innerRadiusPct?: number
  showLabel?: boolean
  label?: string
  className?: string
}

export const DonutChart = React.forwardRef<HTMLDivElement, DonutChartProps>(
  (
    {
      data = [],
      category = "value",
      index = "name",
      colors = AvailableChartColors,
      valueFormatter = (value: number) => value.toString(),
      innerRadiusPct = 62,
      showLabel = true,
      label,
      className,
      ...other
    },
    ref,
  ) => {
    const categoryColors = React.useMemo(() => {
      const map = new Map<string, AvailableChartColorsKeys>()
      data.forEach((d, i) => map.set(String(d[index]), colors[i % colors.length]))
      return map
    }, [data, index, colors])

    const total = data.reduce((sum, d) => sum + (Number(d[category]) || 0), 0)

    return (
      <div ref={ref} className={cx("h-full w-full", className)} {...other}>
        <ResponsiveContainer width="100%" height="100%">
          <RechartsPieChart>
            <Tooltip
              wrapperStyle={{ outline: "none" }}
              content={({ active, payload }) => (
                <DonutChartTooltip
                  active={active}
                  // Recharts' payload shape only partially matches ours — cast
                  // at the boundary rather than threading `any` through props.
                  payload={payload as unknown as DonutChartTooltipProps["payload"]}
                  valueFormatter={valueFormatter}
                />
              )}
            />
            <Pie
              data={data}
              nameKey={index}
              dataKey={category}
              innerRadius={`${innerRadiusPct}%`}
              outerRadius="100%"
              stroke=""
              strokeLinejoin="round"
              paddingAngle={data.length > 1 ? 2 : 0}
              isAnimationActive
            >
              {data.map((d, i) => {
                const color = categoryColors.get(String(d[index])) ?? "gray"
                return (
                  <Cell
                    key={`cell-${i}`}
                    className={cx(getColorClassName(color, "fill"), "stroke-background")}
                    strokeWidth={2}
                  />
                )
              })}
            </Pie>
          </RechartsPieChart>
        </ResponsiveContainer>
        {showLabel && total > 0 ? (
          <div className="pointer-events-none -mt-[52%] flex flex-col items-center justify-center text-center">
            <span className="text-2xl font-semibold text-foreground tabular-nums">
              {valueFormatter(total)}
            </span>
            {label ? <span className="text-xs text-muted-foreground">{label}</span> : null}
          </div>
        ) : null}
      </div>
    )
  },
)

DonutChart.displayName = "DonutChart"

/** Small side legend — swatch + name + value — for use next to a DonutChart. */
export function DonutChartLegend({
  data,
  category = "value",
  index = "name",
  colors = AvailableChartColors,
  valueFormatter = (value: number) => value.toString(),
  hrefs,
}: {
  data: DonutChartDatum[]
  category?: string
  index?: string
  colors?: AvailableChartColorsKeys[]
  valueFormatter?: (value: number) => string
  /** One link per row, in the order of `data`. */
  hrefs?: string[]
}) {
  return (
    <ul className="flex flex-col gap-1.5">
      {data.map((d, i) => {
        const color = colors[i % colors.length]
        return (
          <li key={String(d[index])} className="flex items-center gap-2 text-sm">
            <span className={cx("size-2.5 shrink-0 rounded-full", getColorClassName(color, "bg"))} />
            {hrefs?.[i] ? (
              <Link href={hrefs[i]} className="flex-1 truncate text-muted-foreground hover:text-foreground hover:underline">
                {d[index]}
              </Link>
            ) : (
              <span className="flex-1 truncate text-muted-foreground">{d[index]}</span>
            )}
            <span className="font-medium text-foreground tabular-nums">
              {valueFormatter(Number(d[category]) || 0)}
            </span>
          </li>
        )
      })}
    </ul>
  )
}
