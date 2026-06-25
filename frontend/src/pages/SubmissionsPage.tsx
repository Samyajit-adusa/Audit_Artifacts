import { useState, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { Download, Clock, CheckCircle, AlertCircle } from 'lucide-react'
import axios from 'axios'

interface Submission {
  id: string
  signoff_document_id: string
  sent_to_name: string
  sent_to_email: string
  sent_date: string
  status: 'pending' | 'approved' | 'rejected'
  approval_date: string | null
  approved_by_name: string | null
  project_title: string
  jira_story_key: string
  project_id: string
  project_name: string
}

export default function SubmissionsPage() {
  const navigate = useNavigate()
  const [submissions, setSubmissions] = useState<Submission[]>([])
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState<'all' | 'pending' | 'approved' | 'rejected'>('all')
  const [error, setError] = useState<string | null>(null)
  const [currentUserId, setCurrentUserId] = useState('')
  const [downloadingId, setDownloadingId] = useState<string | null>(null)
  const latestFetchRequestRef = useRef(0)

  useEffect(() => {
    // Check for switched user first, then regular user
    const switchedUserId = localStorage.getItem('switchedUserId') || ''
    if (switchedUserId) {
      setCurrentUserId(switchedUserId)
      return
    }

    const fromStorage = localStorage.getItem('userId') || ''
    if (fromStorage) {
      setCurrentUserId(fromStorage)
      return
    }

    axios.get('/api/users/me')
      .then((res) => {
        const id = res?.data?.id || ''
        if (id) {
          setCurrentUserId(id)
          localStorage.setItem('userId', id)
        }
      })
      .catch(() => {
        setError('Failed to resolve current user')
      })
  }, [])

  // Re-fetch when switched user context changes
  useEffect(() => {
    const handleStorageChange = () => {
      const switchedUserId = localStorage.getItem('switchedUserId') || ''
      if (switchedUserId) {
        setCurrentUserId(switchedUserId)
      } else {
        const regularUserId = localStorage.getItem('userId') || ''
        if (regularUserId) {
          setCurrentUserId(regularUserId)
        }
      }
    }

    window.addEventListener('storage', handleStorageChange)
    return () => window.removeEventListener('storage', handleStorageChange)
  }, [])

  useEffect(() => {
    if (currentUserId) {
      fetchSubmissions()
    }
  }, [filter, currentUserId])

  // Auto-refresh submissions every 30 seconds to catch status updates
  useEffect(() => {
    if (!currentUserId) return

    const interval = setInterval(() => {
      fetchSubmissions()
    }, 30000) // Refresh every 30 seconds

    return () => clearInterval(interval)
  }, [currentUserId, filter])

  const fetchSubmissions = async () => {
    const requestId = ++latestFetchRequestRef.current

    try {
      setLoading(true)
      setError(null)
      const encodedUserId = encodeURIComponent(currentUserId)
      const url = filter === 'all' 
        ? `/api/signoff/submissions/my/${encodedUserId}`
        : `/api/signoff/submissions/my/${encodedUserId}?status=${filter}`
      
      const response = await axios.get(url)
      if (requestId !== latestFetchRequestRef.current) {
        return
      }
      setSubmissions(response.data || [])
      setError(null)
    } catch (err) {
      if (requestId !== latestFetchRequestRef.current || axios.isCancel(err)) {
        return
      }
      console.error('Error fetching submissions:', err)
      setError(submissions.length > 0
        ? 'Unable to refresh submissions right now. Showing last loaded data.'
        : 'Failed to load submissions')
    } finally {
      if (requestId === latestFetchRequestRef.current) {
        setLoading(false)
      }
    }
  }

  const handleDownload = async (signoffId: string, projectTitle: string) => {
    try {
      setDownloadingId(signoffId)
      const response = await axios.get(`/api/signoff/document/${signoffId}/download?userId=${encodeURIComponent(currentUserId)}`, {
        responseType: 'blob'
      })
      const url = window.URL.createObjectURL(new Blob([response.data]))
      const link = document.createElement('a')
      link.href = url
      link.setAttribute('download', `SignOff_${projectTitle}.docx`)
      document.body.appendChild(link)
      link.click()
      link.parentNode?.removeChild(link)
      window.URL.revokeObjectURL(url)
    } catch (err) {
      console.error('Error downloading document:', err)
      alert('Failed to download document')
    } finally {
      setDownloadingId(null)
    }
  }

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'pending':
        return 'bg-yellow-50 border-yellow-200'
      case 'approved':
        return 'bg-green-50 border-green-200'
      case 'rejected':
        return 'bg-red-50 border-red-200'
      default:
        return 'bg-gray-50 border-gray-200'
    }
  }

  const getStatusIcon = (status: string) => {
    switch (status) {
      case 'pending':
        return <Clock className="w-5 h-5 text-yellow-600" />
      case 'approved':
        return <CheckCircle className="w-5 h-5 text-green-600" />
      case 'rejected':
        return <AlertCircle className="w-5 h-5 text-red-600" />
      default:
        return null
    }
  }

  const formatDate = (dateString: string) => {
    const date = new Date(dateString)
    return date.toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    })
  }

  if (loading) {
    return (
      <div className="flex justify-center items-center h-64 glass-card rounded-2xl">
        <div className="text-center">
          <div className="inline-block animate-spin rounded-full h-8 w-8 border-b-2 border-cyan-700 mb-4"></div>
          <p className="text-slate-600">Loading submissions...</p>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-6 fade-in">
      {/* Header */}
      <section className="glass-card rounded-3xl p-6 lg:p-8 soft-grid">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <p className="inline-flex items-center rounded-full px-3 py-1 text-xs font-semibold uppercase tracking-wide brand-chip mb-3">
              Sender Workspace
            </p>
            <h1 className="text-3xl lg:text-4xl font-bold text-slate-900">My Submissions</h1>
            <p className="text-slate-600 mt-1">Track all sign-off documents you've sent for approval</p>
          </div>
          <div className="surface-card rounded-xl px-4 py-3">
            <p className="text-xs uppercase tracking-wide text-slate-500">Visible Records</p>
            <p className="text-2xl font-bold text-slate-900">{submissions.length}</p>
            <p className="text-xs text-slate-500">Current filter: {filter}</p>
          </div>
        </div>
      </section>

      {/* Filter Tabs */}
      <div className="surface-card rounded-2xl p-2 flex flex-wrap gap-2">
        {(['all', 'pending', 'approved', 'rejected'] as const).map((tab) => (
          <button
            key={tab}
            onClick={() => setFilter(tab)}
            className={`px-4 py-2 font-semibold rounded-xl transition-colors ${
              filter === tab
                ? 'bg-cyan-700 text-white'
                : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
            }`}
          >
            {tab.charAt(0).toUpperCase() + tab.slice(1)}
            {tab === 'pending' && submissions.filter(s => s.status === 'pending').length > 0 && (
              <span className="ml-2 px-2 py-0.5 bg-yellow-100 text-yellow-800 rounded-full text-xs font-bold">
                {submissions.filter(s => s.status === 'pending').length}
              </span>
            )}
            {tab === 'rejected' && submissions.filter(s => s.status === 'rejected').length > 0 && (
              <span className="ml-2 px-2 py-0.5 bg-red-100 text-red-800 rounded-full text-xs font-bold">
                {submissions.filter(s => s.status === 'rejected').length}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* Error message */}
      {error && (
        <div className="bg-red-50 border border-red-200 rounded-xl p-4">
          <p className="text-red-800">{error}</p>
        </div>
      )}

      {/* Submissions List */}
      {submissions.length === 0 ? (
        <div className="text-center py-12 surface-card rounded-2xl">
          <p className="text-slate-500">No submissions found</p>
        </div>
      ) : (
        <div className="space-y-4">
          {submissions.map((submission) => (
            <div
              key={submission.id}
              className={`border rounded-2xl p-6 ${getStatusColor(submission.status)} elevate-hover`}
            >
              <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between mb-4">
                <div className="flex-1">
                  <div className="flex items-center gap-2 mb-2">
                    {getStatusIcon(submission.status)}
                    <h3 className="font-semibold text-slate-900">
                      {submission.project_title}
                    </h3>
                    {submission.jira_story_key && (
                      <span className="text-sm text-slate-700 bg-white/90 px-2 py-1 rounded-lg border border-slate-200">
                        {submission.jira_story_key}
                      </span>
                    )}
                  </div>
                  <p className="text-sm text-slate-600">
                    Project: {submission.project_name}
                  </p>
                </div>
                <div className="text-left md:text-right">
                  <p className="text-sm font-semibold text-slate-900">
                    {submission.status.charAt(0).toUpperCase() + submission.status.slice(1)}
                  </p>
                  <p className="text-xs text-slate-500">
                    Sent: {formatDate(submission.sent_date)}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
                <div>
                  <p className="text-xs text-slate-600 uppercase tracking-wide">Sent To</p>
                  <p className="text-sm font-medium text-slate-900">
                    {submission.sent_to_name}
                  </p>
                  <p className="text-xs text-slate-500">{submission.sent_to_email}</p>
                </div>
                {submission.status === 'approved' && submission.approval_date && (
                  <div>
                    <p className="text-xs text-slate-600 uppercase tracking-wide">Approved By</p>
                    <p className="text-sm font-medium text-slate-900">
                      {submission.approved_by_name || 'System'}
                    </p>
                    <p className="text-xs text-slate-500">
                      {formatDate(submission.approval_date)}
                    </p>
                  </div>
                )}
              </div>

              {/* Actions */}
              <div className="flex flex-wrap gap-2">
                <button
                  onClick={() => handleDownload(submission.signoff_document_id, submission.project_title)}
                  disabled={downloadingId === submission.signoff_document_id}
                  className="inline-flex items-center gap-2 px-4 py-2 bg-white border border-slate-300 rounded-xl text-slate-700 hover:bg-slate-50 transition-colors font-semibold disabled:opacity-60"
                >
                  <Download className="w-4 h-4" />
                  {downloadingId === submission.signoff_document_id ? 'Downloading...' : 'Download Document'}
                </button>
                {submission.status === 'rejected' && (
                  <button
                    onClick={() => navigate(`/signoff/new/${submission.project_id}?prefillJira=${encodeURIComponent(submission.jira_story_key || '')}&resubmitFrom=${encodeURIComponent(submission.signoff_document_id)}`)}
                    className="inline-flex items-center gap-2 px-4 py-2 bg-cyan-700 border border-cyan-800 rounded-xl text-white hover:bg-cyan-800 transition-colors font-semibold"
                  >
                    Create Resubmission
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
