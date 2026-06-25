import { useEffect, useMemo, useState } from 'react'
import axios from 'axios'
import { AlertTriangle, BarChart3, Clock3, Gauge, RefreshCw } from 'lucide-react'

type KpiSummary = {
  windowDays: number
  totals: {
    approvals: number
    signoffs: number
  }
  approvalStatus: {
    approved: number
    rejected: number
    pending: number
    approvalRate: number
    rejectionRate: number
  }
  signoffStatus: {
    approved: number
    rejected: number
    pendingApproval: number
    completionRate: number
  }
  cycleTimesHours: {
    approvalLeadTimeAvg: number | null
    signoffCycleTimeAvg: number | null
    pendingApprovalAgeAvg: number | null
  }
}

type DelayPrediction = {
  signoffId: string
  projectId: string
  projectTitle: string
  riskLevel: string
  pendingApprovals: number
  maxPendingAgeHours: number
  avgPendingAgeHours: number
  reminderCount: number
  rejectedCount: number
  score: number
  predictedDelayRisk: 'low' | 'medium' | 'high'
  factors: string[]
}

type DelayRiskResponse = {
  windowDays: number
  summary: {
    totalMonitored: number
    high: number
    medium: number
    low: number
  }
  predictions: DelayPrediction[]
}

function safeNumber(value: unknown, fallback = 0): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function normalizeSummary(payload: unknown): KpiSummary {
  const raw = (payload || {}) as Record<string, any>
  return {
    windowDays: safeNumber(raw.windowDays, 30),
    totals: {
      approvals: safeNumber(raw.totals?.approvals, 0),
      signoffs: safeNumber(raw.totals?.signoffs, 0),
    },
    approvalStatus: {
      approved: safeNumber(raw.approvalStatus?.approved, 0),
      rejected: safeNumber(raw.approvalStatus?.rejected, 0),
      pending: safeNumber(raw.approvalStatus?.pending, 0),
      approvalRate: safeNumber(raw.approvalStatus?.approvalRate, 0),
      rejectionRate: safeNumber(raw.approvalStatus?.rejectionRate, 0),
    },
    signoffStatus: {
      approved: safeNumber(raw.signoffStatus?.approved, 0),
      rejected: safeNumber(raw.signoffStatus?.rejected, 0),
      pendingApproval: safeNumber(raw.signoffStatus?.pendingApproval, 0),
      completionRate: safeNumber(raw.signoffStatus?.completionRate, 0),
    },
    cycleTimesHours: {
      approvalLeadTimeAvg:
        raw.cycleTimesHours?.approvalLeadTimeAvg === null
          ? null
          : safeNumber(raw.cycleTimesHours?.approvalLeadTimeAvg, 0),
      signoffCycleTimeAvg:
        raw.cycleTimesHours?.signoffCycleTimeAvg === null
          ? null
          : safeNumber(raw.cycleTimesHours?.signoffCycleTimeAvg, 0),
      pendingApprovalAgeAvg:
        raw.cycleTimesHours?.pendingApprovalAgeAvg === null
          ? null
          : safeNumber(raw.cycleTimesHours?.pendingApprovalAgeAvg, 0),
    },
  }
}

function normalizeDelayRisk(payload: unknown): DelayRiskResponse {
  const raw = (payload || {}) as Record<string, any>
  const predictionsSource = Array.isArray(raw.predictions) ? raw.predictions : []
  const predictions = predictionsSource.map((item: Record<string, any>) => ({
    signoffId: String(item?.signoffId || ''),
    projectId: String(item?.projectId || ''),
    projectTitle: String(item?.projectTitle || ''),
    riskLevel: String(item?.riskLevel || 'low'),
    pendingApprovals: safeNumber(item?.pendingApprovals, 0),
    maxPendingAgeHours: safeNumber(item?.maxPendingAgeHours, 0),
    avgPendingAgeHours: safeNumber(item?.avgPendingAgeHours, 0),
    reminderCount: safeNumber(item?.reminderCount, 0),
    rejectedCount: safeNumber(item?.rejectedCount, 0),
    score: safeNumber(item?.score, 0),
    predictedDelayRisk: (['low', 'medium', 'high'].includes(String(item?.predictedDelayRisk || ''))
      ? String(item.predictedDelayRisk)
      : 'low') as 'low' | 'medium' | 'high',
    factors: Array.isArray(item?.factors) ? item.factors.map((f: unknown) => String(f)) : [],
  }))

  return {
    windowDays: safeNumber(raw.windowDays, 30),
    summary: {
      totalMonitored: safeNumber(raw.summary?.totalMonitored, predictions.length),
      high: safeNumber(raw.summary?.high, 0),
      medium: safeNumber(raw.summary?.medium, 0),
      low: safeNumber(raw.summary?.low, 0),
    },
    predictions,
  }
}

const riskTone: Record<string, string> = {
  low: 'bg-emerald-50 text-emerald-700',
  medium: 'bg-amber-50 text-amber-700',
  high: 'bg-red-50 text-red-700',
}

function formatHours(value: number | null): string {
  if (value === null || Number.isNaN(value)) return 'N/A'
  return `${value.toFixed(1)}h`
}

export default function ExecutiveDashboard() {
  const [days, setDays] = useState<number>(30)
  const [loading, setLoading] = useState<boolean>(true)
  const [error, setError] = useState<string>('')
  const [summary, setSummary] = useState<KpiSummary | null>(null)
  const [delayRisk, setDelayRisk] = useState<DelayRiskResponse | null>(null)

  async function fetchData(windowDays: number, signal?: AbortSignal): Promise<void> {
    try {
      setLoading(true)
      setError('')
      const [summaryRes, riskRes] = await Promise.allSettled([
        axios.get(`/api/approvals/kpi/summary?days=${windowDays}`, { signal }),
        axios.get(`/api/approvals/kpi/predictive-delay-risk?days=${windowDays}`, { signal }),
      ])

      const summaryOk = summaryRes.status === 'fulfilled'
      const riskOk = riskRes.status === 'fulfilled'

      if (summaryOk) {
        setSummary(normalizeSummary(summaryRes.value.data))
      } else {
        setSummary(null)
        console.error('Failed to fetch executive summary:', summaryRes.reason)
      }

      if (riskOk) {
        setDelayRisk(normalizeDelayRisk(riskRes.value.data))
      } else {
        setDelayRisk(null)
        console.error('Failed to fetch predictive delay risk:', riskRes.reason)
      }

      if (!summaryOk && !riskOk) {
        setError('Failed to load executive dashboard metrics. Please try again.')
      } else if (!summaryOk || !riskOk) {
        setError('Some executive dashboard metrics are temporarily unavailable. Showing available data.')
      }
    } catch (err) {
      console.error('Failed to fetch executive dashboard data:', err)
      setError('Failed to load executive dashboard metrics. Please try again.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    const controller = new AbortController()
    fetchData(days, controller.signal).catch((err) => {
      if (err.name !== 'AbortError') {
        console.error('Error fetching data:', err)
      }
    })
    return () => controller.abort()
  }, [days])

  const topPredictions = useMemo(() => {
    return (Array.isArray(delayRisk?.predictions) ? delayRisk.predictions : []).slice(0, 8)
  }, [delayRisk])

  return (
    <div>
      <div className="mb-8 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Executive Dashboard</h1>
          <p className="text-gray-500 mt-1">Portfolio health, approval throughput, and predictive delay risk</p>
        </div>
        <div className="flex items-center gap-3">
          <select
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
            className="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
          >
            <option value={7}>Last 7 days</option>
            <option value={30}>Last 30 days</option>
            <option value={90}>Last 90 days</option>
          </select>
          <button
            onClick={() => fetchData(days).catch((err) => {
              if (err.name !== 'AbortError') {
                console.error('Error refreshing data:', err)
              }
            })}
            className="inline-flex items-center gap-2 px-3 py-2 rounded-lg bg-blue-600 text-white hover:bg-blue-700"
          >
            <RefreshCw className="w-4 h-4" /> Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="mb-6 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-red-700">
          {error}
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center h-64">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4 mb-8">
            <div className="bg-white rounded-xl border border-gray-200 p-5">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm text-gray-500">Approval Rate</p>
                  <p className="text-2xl font-bold text-gray-900">{summary?.approvalStatus.approvalRate ?? 0}%</p>
                </div>
                <Gauge className="w-6 h-6 text-blue-600" />
              </div>
            </div>
            <div className="bg-white rounded-xl border border-gray-200 p-5">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm text-gray-500">Completion Rate</p>
                  <p className="text-2xl font-bold text-gray-900">{summary?.signoffStatus.completionRate ?? 0}%</p>
                </div>
                <BarChart3 className="w-6 h-6 text-indigo-600" />
              </div>
            </div>
            <div className="bg-white rounded-xl border border-gray-200 p-5">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm text-gray-500">Avg Approval Lead Time</p>
                  <p className="text-2xl font-bold text-gray-900">{formatHours(summary?.cycleTimesHours.approvalLeadTimeAvg ?? null)}</p>
                </div>
                <Clock3 className="w-6 h-6 text-amber-600" />
              </div>
            </div>
            <div className="bg-white rounded-xl border border-gray-200 p-5">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm text-gray-500">High Delay Risk</p>
                  <p className="text-2xl font-bold text-gray-900">{delayRisk?.summary.high ?? 0}</p>
                </div>
                <AlertTriangle className="w-6 h-6 text-red-600" />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-3 gap-6 mb-8">
            <div className="xl:col-span-2 bg-white rounded-xl border border-gray-200">
              <div className="px-5 py-4 border-b border-gray-100">
                <h2 className="font-semibold text-gray-900">Top Delay-Risk Sign-Offs</h2>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead className="bg-gray-50 border-b border-gray-100">
                    <tr>
                      <th className="text-left px-5 py-3 text-xs font-medium text-gray-500 uppercase">Project</th>
                      <th className="text-left px-5 py-3 text-xs font-medium text-gray-500 uppercase">Risk</th>
                      <th className="text-left px-5 py-3 text-xs font-medium text-gray-500 uppercase">Score</th>
                      <th className="text-left px-5 py-3 text-xs font-medium text-gray-500 uppercase">Pending</th>
                      <th className="text-left px-5 py-3 text-xs font-medium text-gray-500 uppercase">Max Age</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {topPredictions.map((item) => (
                      <tr key={item.signoffId} className="hover:bg-gray-50">
                        <td className="px-5 py-3">
                          <p className="font-medium text-gray-900 line-clamp-1">{item.projectTitle || item.projectId}</p>
                          <p className="text-xs text-gray-500">{item.signoffId.slice(0, 8)}...</p>
                        </td>
                        <td className="px-5 py-3">
                          <span className={`px-2 py-1 rounded-full text-xs font-medium ${riskTone[item.predictedDelayRisk] || riskTone.low}`}>
                            {item.predictedDelayRisk.toUpperCase()}
                          </span>
                        </td>
                        <td className="px-5 py-3 font-semibold text-gray-800">{item.score}</td>
                        <td className="px-5 py-3 text-gray-700">{item.pendingApprovals}</td>
                        <td className="px-5 py-3 text-gray-700">{formatHours(item.maxPendingAgeHours)}</td>
                      </tr>
                    ))}
                    {topPredictions.length === 0 && (
                      <tr>
                        <td colSpan={5} className="px-5 py-8 text-center text-gray-500">
                          No pending sign-offs in the selected window.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="bg-white rounded-xl border border-gray-200 p-5">
              <h2 className="font-semibold text-gray-900 mb-4">Risk Distribution</h2>
              <div className="space-y-3">
                <div className="flex items-center justify-between rounded-lg bg-red-50 px-3 py-2">
                  <span className="text-sm font-medium text-red-700">High</span>
                  <span className="text-sm font-semibold text-red-900">{delayRisk?.summary.high ?? 0}</span>
                </div>
                <div className="flex items-center justify-between rounded-lg bg-amber-50 px-3 py-2">
                  <span className="text-sm font-medium text-amber-700">Medium</span>
                  <span className="text-sm font-semibold text-amber-900">{delayRisk?.summary.medium ?? 0}</span>
                </div>
                <div className="flex items-center justify-between rounded-lg bg-emerald-50 px-3 py-2">
                  <span className="text-sm font-medium text-emerald-700">Low</span>
                  <span className="text-sm font-semibold text-emerald-900">{delayRisk?.summary.low ?? 0}</span>
                </div>
              </div>

              <div className="mt-5 pt-4 border-t border-gray-100 text-sm text-gray-600 space-y-2">
                <p>Total approvals: <span className="font-semibold text-gray-900">{summary?.totals.approvals ?? 0}</span></p>
                <p>Total sign-offs: <span className="font-semibold text-gray-900">{summary?.totals.signoffs ?? 0}</span></p>
                <p>Pending approvals: <span className="font-semibold text-gray-900">{summary?.approvalStatus.pending ?? 0}</span></p>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
