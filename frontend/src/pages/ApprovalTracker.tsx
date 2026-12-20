import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { CheckCircle, Clock, XCircle, Eye, Trash2, ShieldAlert, Download, ChevronUp, ChevronDown, Share2 } from 'lucide-react'
import axios from 'axios'

const SHAREPOINT_FOLDER_URL = 'https://aholddelhaize.sharepoint.com/:f:/r/sites/RBSQA/Shared%20Documents/RBS%20QA-CoE/03%20-%20Project%20Docs/BI_DM/BIDM_Offshore_Documents/BIDM%20QA%20Automation/GitHub%20Copilot%20Signoff?csf=1&web=1&e=QjPOD7'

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
  sharepoint_url?: string
}

type SortColumn = 'project' | 'sprint' | 'creator' | 'date' | 'status' | null
type SortOrder = 'asc' | 'desc'

export default function ApprovalTracker() {
  const [documents, setDocuments] = useState<SignOffDoc[]>([])
  const [loading, setLoading] = useState(true)
  const [authorized, setAuthorized] = useState<boolean | null>(null)
  const [currentUserId, setCurrentUserId] = useState<string>('')
  const [isAdmin, setIsAdmin] = useState(false)
  const [downloadingId, setDownloadingId] = useState<string | null>(null)
  const [sharepointUploadingId, setSharepointUploadingId] = useState<string | null>(null)
  const [sortColumn, setSortColumn] = useState<SortColumn>(null)
  const [sortOrder, setSortOrder] = useState<SortOrder>('asc')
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
      // Approval Tracker should show documents assigned to the current user (approver-scoped)
      // Admins see all; non-admins see only their assigned documents
      const url = `/api/signoff?userId=${encodeURIComponent(userId)}`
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

// S6: only open URLs that are HTTPS SharePoint links
function safeOpenUrl(url: string | undefined): void {
  if (!url) return
  try {
    const parsed = new URL(url)
    if (parsed.protocol === 'https:' && parsed.hostname.endsWith('.sharepoint.com')) {
      window.open(url, '_blank', 'noopener,noreferrer')
    }
  } catch {
    // invalid URL — do nothing
  }
}

  async function handleViewSharePoint(doc: SignOffDoc) {
    try {
      setSharepointUploadingId(doc.id)

      // First, try to get existing SharePoint URL
      if (doc.sharepoint_url) {
        safeOpenUrl(SHAREPOINT_FOLDER_URL)
        return
      }

      // If no existing URL, upload to SharePoint first
      const uploadResponse = await axios.post(
        `/api/signoff/document/${doc.id}/upload-sharepoint?userId=${encodeURIComponent(currentUserId)}`
      )

      if (uploadResponse.data.success && uploadResponse.data.webUrl) {
        // Update the document in state with the new URL
        setDocuments(documents.map(d => 
          d.id === doc.id 
            ? { ...d, sharepoint_url: uploadResponse.data.webUrl }
            : d
        ))
        // Open SharePoint folder (not the individual document URL)
        safeOpenUrl(SHAREPOINT_FOLDER_URL)
      } else {
        alert(uploadResponse.data.error || 'Failed to upload to SharePoint')
      }
    } catch (error: any) {
      console.error('Failed to upload/view SharePoint document:', error)
      alert(error.response?.data?.error || 'Failed to access SharePoint document')
    } finally {
      setSharepointUploadingId(null)
    }
  }

  function handleViewApproval(doc: SignOffDoc) {
    navigate(`/approvals/${doc.id}`)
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

  function handleSort(column: SortColumn) {
    if (sortColumn === column) {
      // Toggle sort order if clicking the same column
      setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc')
    } else {
      // Set new column and default to ascending
      setSortColumn(column)
      setSortOrder('asc')
    }
  }

  function getSortedDocuments(): SignOffDoc[] {
    if (!sortColumn) return documents

    const sorted = [...documents].sort((a, b) => {
      let aVal: string | number | Date = ''
      let bVal: string | number | Date = ''

      switch (sortColumn) {
        case 'project':
          aVal = a.project_name.toLowerCase()
          bVal = b.project_name.toLowerCase()
          break
        case 'sprint':
          aVal = a.sprint_name.toLowerCase()
          bVal = b.sprint_name.toLowerCase()
          break
        case 'creator':
          aVal = a.creator_name.toLowerCase()
          bVal = b.creator_name.toLowerCase()
          break
        case 'date':
          aVal = new Date(a.created_at).getTime()
          bVal = new Date(b.created_at).getTime()
          break
        case 'status':
          aVal = a.status.toLowerCase()
          bVal = b.status.toLowerCase()
          break
        default:
          return 0
      }

      if (aVal < bVal) return sortOrder === 'asc' ? -1 : 1
      if (aVal > bVal) return sortOrder === 'asc' ? 1 : -1
      return 0
    })

    return sorted
  }

  function SortHeader({ column, label }: { column: SortColumn; label: string }) {
    const isActive = sortColumn === column
    return (
      <th
        onClick={() => handleSort(column)}
        className={`text-left px-6 py-3 text-xs font-semibold uppercase tracking-wider cursor-pointer select-none ${
          isActive
            ? 'bg-cyan-50 text-cyan-700'
            : 'text-slate-500 hover:bg-slate-100'
        }`}
      >
        <div className="flex items-center gap-2">
          {label}
          {isActive && (
            sortOrder === 'asc' ? (
              <ChevronUp className="w-3 h-3" />
            ) : (
              <ChevronDown className="w-3 h-3" />
            )
          )}
        </div>
      </th>
    )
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
                <SortHeader column="project" label="Project" />
                <SortHeader column="sprint" label="Sprint" />
                <SortHeader column="creator" label="Created By" />
                <SortHeader column="date" label="Date" />
                <SortHeader column="status" label="Status" />
                <th className="text-left px-6 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wider">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {getSortedDocuments().map((doc) => (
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
                        onClick={() => handleViewApproval(doc)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-cyan-700/10 text-cyan-700 hover:bg-cyan-700/20 text-sm font-semibold"
                        title="View and take approval action"
                      >
                        <Eye className="w-4 h-4" /> View
                      </button>
                      <button
                        onClick={() => handleViewSharePoint(doc)}
                        disabled={sharepointUploadingId === doc.id}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-cyan-700/10 text-cyan-700 hover:bg-cyan-700/20 disabled:opacity-50 text-sm font-semibold"
                        title={doc.sharepoint_url ? 'Open SharePoint folder' : 'Upload to SharePoint and open folder'}
                      >
                        <Share2 className="w-4 h-4" /> {sharepointUploadingId === doc.id ? 'Loading...' : 'SharePoint'}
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
