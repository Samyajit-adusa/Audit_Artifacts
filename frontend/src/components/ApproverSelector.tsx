import { useEffect, useState } from 'react'
import { UserPlus, X } from 'lucide-react'
import axios from 'axios'

interface Approver {
  id: string
  name: string
  email: string
  position: string
}

interface ApproverSelectorProps {
  projectId: string
  selectedApprovers: Approver[]
  onSelectionChange: (approvers: Approver[]) => void
}

export default function ApproverSelector({ projectId, selectedApprovers, onSelectionChange }: ApproverSelectorProps) {
  const [suggestedApprovers, setSuggestedApprovers] = useState<Approver[]>([])
  const [customEmail, setCustomEmail] = useState('')
  const [customName, setCustomName] = useState('')
  const [customPosition, setCustomPosition] = useState('')

  useEffect(() => {
    fetchSuggestedApprovers()
  }, [projectId])

  async function fetchSuggestedApprovers() {
    try {
      const response = await axios.get(`/api/projects/${projectId}/approvers`)
      setSuggestedApprovers(response.data || [])
      // Auto-select suggested approvers
      if (response.data?.length > 0 && selectedApprovers.length === 0) {
        onSelectionChange(response.data)
      }
    } catch (error) {
      console.error('Failed to fetch approvers:', error)
    }
  }

  function toggleApprover(approver: Approver) {
    const exists = selectedApprovers.find(a => a.email === approver.email)
    if (exists) {
      onSelectionChange(selectedApprovers.filter(a => a.email !== approver.email))
    } else {
      onSelectionChange([...selectedApprovers, approver])
    }
  }

  function addCustomApprover() {
    if (!customEmail || !customName || !customPosition) return
    const newApprover: Approver = {
      id: `custom-${Date.now()}`,
      name: customName,
      email: customEmail,
      position: customPosition,
    }
    onSelectionChange([...selectedApprovers, newApprover])
    setCustomEmail('')
    setCustomName('')
    setCustomPosition('')
  }

  return (
    <div className="space-y-6">
      {/* Suggested Approvers */}
      {suggestedApprovers.length > 0 && (
        <div>
          <h3 className="text-sm font-semibold text-slate-700 mb-3">Suggested Approvers (based on project config)</h3>
          <div className="space-y-2">
            {suggestedApprovers.map((approver) => {
              const isSelected = selectedApprovers.some(a => a.email === approver.email)
              return (
                <div
                  key={approver.email}
                  onClick={() => toggleApprover(approver)}
                  className={`flex items-center justify-between p-3 rounded-xl border cursor-pointer transition-all ${
                    isSelected
                      ? 'border-cyan-700/30 bg-cyan-700/10'
                      : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  <div>
                    <p className="font-semibold text-slate-900">{approver.name}</p>
                    <p className="text-sm text-slate-500">{approver.position} - {approver.email}</p>
                  </div>
                  <input
                    type="checkbox"
                    checked={isSelected}
                    onChange={() => {}}
                    className="w-5 h-5 text-cyan-700 rounded"
                  />
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* Selected Approvers */}
      {selectedApprovers.length > 0 && (
        <div>
          <h3 className="text-sm font-semibold text-slate-700 mb-3">Selected Approvers ({selectedApprovers.length})</h3>
          <div className="flex flex-wrap gap-2">
            {selectedApprovers.map((approver) => (
              <div key={approver.email} className="flex items-center gap-2 px-3 py-1.5 brand-chip rounded-full text-sm font-medium">
                <span>{approver.name} ({approver.position})</span>
                <button onClick={() => toggleApprover(approver)} className="hover:text-slate-900">
                  <X className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Add Custom Approver */}
      <div>
        <h3 className="text-sm font-semibold text-slate-700 mb-3">Add Additional Approver</h3>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <input
            type="text"
            value={customName}
            onChange={(e) => setCustomName(e.target.value)}
            placeholder="Name"
            className="px-3 py-2.5 border border-slate-300 rounded-xl text-sm focus:ring-2 focus:ring-cyan-700/30 focus:border-cyan-700/50"
          />
          <input
            type="email"
            value={customEmail}
            onChange={(e) => setCustomEmail(e.target.value)}
            placeholder="Email"
            className="px-3 py-2.5 border border-slate-300 rounded-xl text-sm focus:ring-2 focus:ring-cyan-700/30 focus:border-cyan-700/50"
          />
          <div className="flex gap-2">
            <input
              type="text"
              value={customPosition}
              onChange={(e) => setCustomPosition(e.target.value)}
              placeholder="Position"
              className="flex-1 px-3 py-2.5 border border-slate-300 rounded-xl text-sm focus:ring-2 focus:ring-cyan-700/30 focus:border-cyan-700/50"
            />
            <button
              onClick={addCustomApprover}
              disabled={!customEmail || !customName || !customPosition}
              className="px-3 py-2.5 bg-cyan-700 text-white border border-cyan-800 rounded-xl hover:bg-cyan-800 disabled:opacity-50"
            >
              <UserPlus className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
