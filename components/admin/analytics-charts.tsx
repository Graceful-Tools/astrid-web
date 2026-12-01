"use client"

/**
 * The charts on /admin/analytics, in one module so the page can load recharts with next/dynamic
 * (ADEV-522). recharts 3.11 took the route's first load past the 360 KiB ceiling when the page
 * imported it statically; the charts only draw after the data arrives, so they have no reason to
 * be in the first load. Every export here shares one chunk.
 */

import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts"
import { CHART_COLORS } from "@/lib/design/chart-colors"

type Row = Record<string, string | number | null>

export function ActivityTrendChart({ data }: { data: Row[] }) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <LineChart data={data}>
        <CartesianGrid strokeDasharray="3 3" />
        <XAxis dataKey="date" tick={{ fontSize: 12 }} />
        <YAxis tick={{ fontSize: 12 }} />
        <Tooltip />
        <Legend />
        <Line type="monotone" dataKey="DAU" stroke={CHART_COLORS.blue} strokeWidth={2} dot={false} />
        <Line type="monotone" dataKey="WAU" stroke={CHART_COLORS.green} strokeWidth={2} dot={false} />
        <Line type="monotone" dataKey="MAU" stroke={CHART_COLORS.violet} strokeWidth={2} dot={false} />
      </LineChart>
    </ResponsiveContainer>
  )
}

export function PlatformTrendChart({ data }: { data: Row[] }) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <LineChart data={data}>
        <CartesianGrid strokeDasharray="3 3" />
        <XAxis dataKey="date" tick={{ fontSize: 12 }} />
        <YAxis tick={{ fontSize: 12 }} />
        <Tooltip />
        <Legend />
        <Line type="monotone" dataKey="Desktop Web" stroke={CHART_COLORS.blue} strokeWidth={2} dot={false} />
        <Line type="monotone" dataKey="iPhone Web" stroke={CHART_COLORS.green} strokeWidth={2} dot={false} />
        <Line type="monotone" dataKey="Android Web" stroke={CHART_COLORS.yellow} strokeWidth={2} dot={false} />
        <Line type="monotone" dataKey="iOS App" stroke={CHART_COLORS.violet} strokeWidth={2} dot={false} />
        <Line type="monotone" dataKey="API" stroke={CHART_COLORS.red} strokeWidth={2} dot={false} />
        <Line type="monotone" dataKey="Unknown" stroke={CHART_COLORS.neutral} strokeWidth={2} dot={false} />
      </LineChart>
    </ResponsiveContainer>
  )
}

export function EventActivityChart({ data }: { data: Row[] }) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={data} layout="vertical">
        <CartesianGrid strokeDasharray="3 3" />
        <XAxis type="number" tick={{ fontSize: 12 }} />
        <YAxis dataKey="name" type="category" tick={{ fontSize: 12 }} width={100} />
        <Tooltip />
        <Bar dataKey="value" fill={CHART_COLORS.blue} radius={[0, 4, 4, 0]} />
      </BarChart>
    </ResponsiveContainer>
  )
}

export function CacheTrendChart({ data }: { data: Row[] }) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <LineChart data={data}>
        <CartesianGrid strokeDasharray="3 3" />
        <XAxis dataKey="date" tick={{ fontSize: 12 }} />
        {/* Two axes: a percentage and a duration do not share a scale. */}
        <YAxis yAxisId="rate" domain={[0, 100]} tick={{ fontSize: 12 }} />
        <YAxis yAxisId="ms" orientation="right" tick={{ fontSize: 12 }} />
        <Tooltip />
        <Legend />
        <Line yAxisId="rate" type="monotone" dataKey="Hit rate %" stroke={CHART_COLORS.blue} strokeWidth={2} dot={false} connectNulls={false} />
        <Line yAxisId="ms" type="monotone" dataKey="Mean lookup ms" stroke={CHART_COLORS.green} strokeWidth={2} dot={false} connectNulls={false} />
        <Line yAxisId="ms" type="monotone" dataKey="Mean load ms" stroke={CHART_COLORS.yellow} strokeWidth={2} dot={false} connectNulls={false} />
      </LineChart>
    </ResponsiveContainer>
  )
}
