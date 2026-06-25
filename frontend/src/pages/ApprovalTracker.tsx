import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { CheckCircle, Clock, XCircle, Eye, Trash2, ShieldAlert, Download } from 'lucide-react'
import axios from 'axios'

interface SignOffDoc {
  id: string
  project_name: string
  project_title: string
  sprint_name: string
  creator_name: string
  status: string
  approved_count: number
  total_approvers: number
  created_at: string
}

export default function ApprovalTracker() {
  const [documents, setDocuments] = useState<SignOffDoc[]>([])
  const [loading, setLoading] = useState(true)
  const [authorized, setAuthorized] = useState<boolean | null>(null)
  const [currentUserId, setCurrentUserId] = useState<string>('')
  const [isAdmin, setIsAdmin] = useState(false)
  const [downloadingId, setDownloadingId] = useState<string | null>(null)
  const navigate = useNavigate()

  useEffect(() => {
    checkAccess()
  }, [])

  async function checkAccess() {
    try {
      const res = await axios.get('/api/users/me')
      const user = res.data

      // Allow access if user has approver/admin role
      if (user.role === 'approver' || user.role === 'admin') {
        setCurrentUserId(user.id)
        setIsAdmin(user.role === 'admin')
        setAuthorized(true)
        fetchDocuments(user.id, user.role === 'admin')
        return
      }

      // Also allow if user has pending approvals OR any approval history
      // (they were selected as an approver on a specific document)
      const approvalsRes = await axios.get(`/api/approvals/pending/${user.id}`)
      
      // Check if user has any approvals (pending, approved, or rejected)
      const allApprovalsRes = await axios.get(`/api/approvals/document/all/${user.id}`)
      
      if ((approvalsRes.data && approvalsRes.data.length > 0) ||
          (allApprovalsRes.data && allApprovalsRes.data.length > 0)) {
        setCurrentUserId(user.id)
        setIsAdmin(false)
        setAuthorized(true)
        fetchDocuments(user.id, false)
      } else {
        setAuthorized(false)
        setLoading(false)
      }
    } catch (error) {
      console.error('Access check failed:', error)
      setAuthorized(false)
      setLoading(false)
    }
  }

  async function fetchDocuments(userId: string, adminView: boolean) {
    try {
      // Approval Tracker should show only documents assigned to the current user,
      // including admins when they act as approvers.
      const url = adminView
        ? `/api/signoff?userId=${encodeURIComponent(userId)}&approverId=${encodeURIComponent(userId)}`
        : `/api/signoff?userId=${encodeURIComponent(userId)}`
      const response = await axios.get(url)
      setDocuments(response.data)
    } catch (error) {
      console.error('Failed to fetch documents:', error)
    } finally {
      setLoading(false)
    }
  }

  async function handleDownload(doc: SignOffDoc) {
    try {
      setDownloadingId(doc.id)
      const response = await axios.get(
        `/api/signoff/document/${doc.id}/download?userId=${encodeURIComponent(currentUserId)}`,
        { responseType: 'blob' }
      )
      const url = window.URL.createObjectURL(new Blob([response.data]))
      const link = document.createElement('a')
      link.href = url
      link.setAttribute('download', `SignOff_${doc.project_title}.docx`)
      document.body.appendChild(link)
      link.click()
      link.parentNode?.removeChild(link)
      window.URL.revokeObjectURL(url)
    } catch (error) {
      console.error('Failed to download document:', error)
      alert('Download failed. You may not have permission to access this document.')
    } finally {
      setDownloadingId(null)
    }
  }

  async function handleDelete(id: string) {
    if (!confirm('Remove this record from Approval Tracker only? This will keep it visible in My Submissions and Executive Dashboard.')) return
    try {
      await axios.delete(`/api/signoff/${id}`)
      setDocuments(documents.filter(d => d.id !== id))
    } catch (error) {
      console.error('Failed to delete document:', error)
      alert('Failed to update tracker visibility.')
    }
  }

  function getStatusBadge(doc: SignOffDoc) {
    if (doc.status === 'approved') {
      return <span className="flex items-center gap-1 px-2 py-1 bg-green-100 text-green-700 rounded-full text-xs font-medium"><CheckCircle className="w-3 h-3" /> Approved</span>
    }
    if (doc.status === 'rejected') {
      return <span className="flex items-center gap-1 px-2 py-1 bg-red-100 text-red-700 rounded-full text-xs font-medium"><XCircle className="w-3 h-3" /> Rejected</span>
    }
    return <span className="flex items-center gap-1 px-2 py-1 bg-amber-100 text-amber-700 rounded-full text-xs font-medium"><Clock className="w-3 h-3" /> Pending ({doc.approved_count}/{doc.total_approvers})</span>
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64 glass-card rounded-2xl">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-cyan-700"></div>
      </div>
    )
  }

  if (authorized === false) {
    return (
      <div className="flex flex-col items-center justify-center h-64">
        <ShieldAlert className="w-16 h-16 text-red-400 mb-4" />
        <h2 className="text-xl font-bold text-slate-900 mb-2">Access Restricted</h2>
        <p className="text-slate-500 text-center max-w-md">
          The Approval Tracker is only accessible to designated approvers.
          If you believe this is an error, please contact your admin.
        </p>
        <button
          onClick={() => navigate('/')}
          className="mt-6 px-6 py-2 bg-cyan-700 text-white rounded-lg hover:bg-cyan-800"
        >
          Back to Dashboard
        </button>
      </div>
    )
  }

  return (
    <div className="space-y-6 fade-in">
      <section className="glass-card rounded-3xl p-6 soft-grid">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="inline-flex items-center rounded-full px-3 py-1 text-xs font-semibold uppercase tracking-wide brand-chip mb-3">
              Approval Operations
            </p>
            <h1 className="text-2xl lg:text-3xl font-bold text-slate-900">Approval Tracker</h1>
            <p className="text-slate-600 mt-1">Track approval progress, review details, and download sign-off documents securely</p>
          </div>
          <div className="surface-card rounded-xl px-4 py-3">
            <p className="text-xs uppercase tracking-wide text-slate-500">Visible Records</p>
            <p className="text-2xl font-bold text-slate-900">{documents.length}</p>
            <p className="text-xs text-slate-500">Assigned approver scope</p>
          </div>
        </div>
      </section>

      <div className="surface-card rounded-2xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px]">
            <thead className="bg-slate-50 border-b border-slate-200">
              <tr>
                <th className="text-left px-6 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wider">Project</th>
                <th className="text-left px-6 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wider">Sprint</th>
                <th className="text-left px-6 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wider">Created By</th>
                <th className="text-left px-6 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wider">Date</th>
                <th className="text-left px-6 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wider">Status</th>
                <th className="text-left px-6 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wider">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {documents.map((doc) => (
                <tr key={doc.id} className="hover:bg-slate-50/70 transition-colors">
                  <td className="px-6 py-4">
                    <p className="font-semibold text-slate-900">{doc.project_name}</p>
                    <p className="text-sm text-slate-500">{doc.project_title}</p>
                  </td>
                  <td className="px-6 py-4 text-sm text-slate-600">{doc.sprint_name}</td>
                  <td className="px-6 py-4 text-sm text-slate-600">{doc.creator_name}</td>
                  <td className="px-6 py-4 text-sm text-slate-500">
                    {new Date(doc.created_at).toLocaleDateString()}
                  </td>
                  <td className="px-6 py-4">{getStatusBadge(doc)}</td>
                  <td className="px-6 py-4">
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => navigate(`/approvals/${doc.id}`)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-cyan-700/10 text-cyan-700 hover:bg-cyan-700/20 text-sm font-semibold"
                      >
                        <Eye className="w-4 h-4" /> View
                      </button>
                      <button
                        onClick={() => handleDownload(doc)}
                        disabled={downloadingId === doc.id}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-emerald-600/10 text-emerald-700 hover:bg-emerald-600/20 disabled:opacity-50 text-sm font-semibold"
                      >
                        <Download className="w-4 h-4" /> {downloadingId === doc.id ? 'Downloading...' : 'Download'}
                      </button>
                      <button
                        onClick={() => handleDelete(doc.id)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-red-600/10 text-red-700 hover:bg-red-600/20 text-sm font-semibold"
                      >
                        <Trash2 className="w-4 h-4" /> Remove
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {documents.length === 0 && (
          <div className="text-center py-12">
            <Clock className="w-12 h-12 text-slate-300 mx-auto mb-4" />
            <h3 className="text-lg font-medium text-slate-900 mb-2">No Sign-Off Documents Yet</h3>
            <p className="text-slate-500">Documents will appear here once you generate your first sign-off.</p>
          </div>
        )}
      </div>
    </div>
  )
}
