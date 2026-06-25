import { useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import { CheckCircle, Clock, XCircle, FileText } from 'lucide-react'
import axios from 'axios'

interface ApprovalDetail {
  id: string
  approver_id: string
  approver_name: string
  approver_email: string
  position: string
  status: string
  approved_at: string | null
  comments: string | null
}

interface SignOffDetail {
  id: string
  project_name: string
  project_title: string
  sprint_name: string
  signoff_response: string
  status: string
  document_path: string
  created_at: string
  approvals: ApprovalDetail[]
}

export default function ApprovalPage() {
  const { signoffId } = useParams()
  const [signoff, setSignoff] = useState<SignOffDetail | null>(null)
  const [currentUserId, setCurrentUserId] = useState<string>('')
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    fetchSignoffAndUser()
  }, [signoffId])

  async function fetchSignoffAndUser() {
    try {
      const [signoffRes, meRes] = await Promise.all([
        axios.get(`/api/signoff/${signoffId}`),
        axios.get('/api/users/me'),
      ])
      setSignoff(signoffRes.data)
      setCurrentUserId(String(meRes.data?.id || ''))
    } catch (error) {
      console.error('Failed to fetch sign-off:', error)
    } finally {
      setLoading(false)
    }
  }

  async function handleApprove(approvalId: string) {
    try {
      await axios.post(`/api/approvals/${approvalId}/approve`, { comments: '' })
      fetchSignoffAndUser()
    } catch (error: unknown) {
      const message = (error as any)?.response?.data?.error || 'Failed to approve'
      alert(message)
      console.error('Failed to approve:', error)
    }
  }

  async function handleReject(approvalId: string) {
    const comments = prompt('Please provide a reason for rejection:')
    if (!comments) return
    try {
      await axios.post(`/api/approvals/${approvalId}/reject`, { comments })
      fetchSignoffAndUser()
    } catch (error: unknown) {
      const message = (error as any)?.response?.data?.error || 'Failed to reject'
      alert(message)
      console.error('Failed to reject:', error)
    }
  }

  if (loading || !signoff) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
      </div>
    )
  }

  return (
    <div className="max-w-3xl mx-auto">
      <div className="mb-8">
        <h1 className="text-2xl font-bold text-gray-900">Sign-Off Approval</h1>
        <p className="text-gray-500 mt-1">{signoff.project_name} — {signoff.sprint_name}</p>
      </div>

      {/* Document Info */}
      <div className="bg-white rounded-xl border border-gray-200 p-6 mb-6">
        <div className="flex items-start gap-4">
          <div className="p-3 bg-blue-50 rounded-lg">
            <FileText className="w-6 h-6 text-blue-600" />
          </div>
          <div className="flex-1">
            <h2 className="font-semibold text-lg">{signoff.project_title}</h2>
            <p className="text-gray-500 text-sm mt-1">Created: {new Date(signoff.created_at).toLocaleDateString()}</p>
            <p className="text-gray-500 text-sm">Sign-off Response: {signoff.signoff_response}</p>
          </div>
          <div>
            {signoff.status === 'approved' && (
              <span className="flex items-center gap-1 px-3 py-1.5 bg-green-100 text-green-700 rounded-full text-sm font-medium">
                <CheckCircle className="w-4 h-4" /> Fully Approved
              </span>
            )}
            {signoff.status === 'pending_approval' && (
              <span className="flex items-center gap-1 px-3 py-1.5 bg-amber-100 text-amber-700 rounded-full text-sm font-medium">
                <Clock className="w-4 h-4" /> Pending Approval
              </span>
            )}
            {signoff.status === 'rejected' && (
              <span className="flex items-center gap-1 px-3 py-1.5 bg-red-100 text-red-700 rounded-full text-sm font-medium">
                <XCircle className="w-4 h-4" /> Rejected
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Approvals List */}
      <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
        <div className="px-6 py-4 border-b border-gray-200">
          <h3 className="font-semibold">Approvers</h3>
        </div>
        <div className="divide-y divide-gray-100">
          {signoff.approvals.map((approval) => (
            <div key={approval.id} className="px-6 py-4 flex items-center justify-between">
              <div>
                <p className="font-medium text-gray-900">{approval.approver_name}</p>
                <p className="text-sm text-gray-500">{approval.position} — {approval.approver_email}</p>
                {approval.comments && (
                  <p className="text-sm text-gray-600 mt-1 italic">"{approval.comments}"</p>
                )}
              </div>
              <div className="flex items-center gap-3">
                {approval.status === 'approved' && (
                  <span className="flex items-center gap-1 text-green-600 text-sm font-medium">
                    <CheckCircle className="w-4 h-4" /> Approved
                    {approval.approved_at && <span className="text-gray-400 ml-1">({new Date(approval.approved_at).toLocaleDateString()})</span>}
                  </span>
                )}
                {approval.status === 'rejected' && (
                  <span className="flex items-center gap-1 text-red-600 text-sm font-medium">
                    <XCircle className="w-4 h-4" /> Rejected
                  </span>
                )}
                {approval.status === 'pending' && signoff.status === 'pending_approval' && (
                  approval.approver_id === currentUserId ? (
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => handleApprove(approval.id)}
                        className="px-3 py-1.5 bg-green-600 text-white text-sm rounded-lg hover:bg-green-700"
                      >
                        Approve
                      </button>
                      <button
                        onClick={() => handleReject(approval.id)}
                        className="px-3 py-1.5 bg-red-600 text-white text-sm rounded-lg hover:bg-red-700"
                      >
                        Reject
                      </button>
                    </div>
                  ) : (
                    <span className="text-sm text-gray-500 font-medium">Awaiting action from assigned approver</span>
                  )
                )}
                {approval.status === 'pending' && signoff.status !== 'pending_approval' && (
                  <span className="text-sm text-gray-500 font-medium">Finalized by another approver</span>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
