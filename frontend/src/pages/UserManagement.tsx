import { FormEvent, useEffect, useState } from 'react'
import axios from 'axios'
import { ShieldCheck, UserPlus, Users, RefreshCw, UserCheck, LogOut, Share2 } from 'lucide-react'

type Role = 'qa_engineer' | 'approver' | 'admin'

interface AppUser {
  id: string
  name: string
  email: string
  role: Role
  department?: string | null
  is_active?: boolean
  created_at?: string
}

interface SharePointFolderUrls {
  docxFolderUrl: string
  pdfFolderUrl: string
}

const roleOptions: Array<{ value: Role; label: string }> = [
  { value: 'qa_engineer', label: 'QA Engineer' },
  { value: 'approver', label: 'Approver' },
  { value: 'admin', label: 'Admin' },
]

export default function UserManagement() {
  const [currentUser, setCurrentUser] = useState<AppUser | null>(null)
  const [switchedUser, setSwitchedUser] = useState<AppUser | null>(null)
  const [switchedUserId, setSwitchedUserId] = useState<string>('')
  const [authorized, setAuthorized] = useState<boolean | null>(null)
  const [users, setUsers] = useState<AppUser[]>([])
  const [loading, setLoading] = useState<boolean>(true)
  const [saving, setSaving] = useState<boolean>(false)
  const [error, setError] = useState<string>('')
  const [success, setSuccess] = useState<string>('')
  const [sharePointFolderUrls, setSharePointFolderUrls] = useState<SharePointFolderUrls | null>(null)

  const [name, setName] = useState<string>('')
  const [email, setEmail] = useState<string>('')
  const [department, setDepartment] = useState<string>('')
  const [role, setRole] = useState<Role>('approver')

  useEffect(() => {
    initialize()
  }, [])

  async function initialize(): Promise<void> {
    try {
      setLoading(true)
      setError('')
      setSuccess('')

      const me = await axios.get('/api/users/me')
      const user = me.data as AppUser
      setCurrentUser(user)

      // Check if there's a switched user in localStorage
      const switchedId = localStorage.getItem('switchedUserId') || ''
      setSwitchedUserId(switchedId)
      if (switchedId) {
        try {
          const switchedUserData = await axios.get(`/api/users/${switchedId}/details`)
          setSwitchedUser(switchedUserData.data as AppUser)
        } catch (err) {
          console.error('Failed to load switched user:', err)
          localStorage.removeItem('switchedUserId')
          setSwitchedUserId('')
          setSwitchedUser(null)
        }
      } else {
        setSwitchedUser(null)
      }

      if (user.role !== 'admin' && user.role !== 'approver') {
        setAuthorized(false)
        setLoading(false)
        return
      }

      setAuthorized(true)
      try {
        const foldersRes = await axios.get(`/api/signoff/sharepoint/folders?userId=${encodeURIComponent(user.id)}`)
        setSharePointFolderUrls(foldersRes.data as SharePointFolderUrls)
      } catch (foldersErr) {
        console.error('Failed to load SharePoint folder URLs:', foldersErr)
        setSharePointFolderUrls(null)
      }
      await fetchUsers(user.id)
    } catch (err) {
      console.error('Failed to initialize user management page:', err)
      setAuthorized(false)
      setError('Failed to load user management page.')
    } finally {
      setLoading(false)
    }
  }

  async function fetchUsers(requesterId: string): Promise<void> {
    const response = await axios.get(`/api/users?userId=${encodeURIComponent(requesterId)}`)
    const userRows = Array.isArray(response.data) ? (response.data as AppUser[]) : []
    setUsers(userRows)
  }

  async function handleSwitchUser(targetUserId: string): Promise<void> {
    try {
      setError('')
      setSuccess('')

      if (targetUserId === '__default__') {
        localStorage.removeItem('switchedUserId')
        setSwitchedUserId('')
        setSwitchedUser(null)
        setSuccess('Switched back to default account context.')
        window.location.reload()
        return
      }

      const targetUser = users.find(u => u.id === targetUserId)
      if (!targetUser) {
        setError('User not found')
        return
      }

      localStorage.setItem('switchedUserId', targetUserId)
      setSwitchedUserId(targetUserId)
      setSwitchedUser(targetUser)
      setSuccess(`Now viewing as ${targetUser.name} (${targetUser.role}).`)
      window.location.reload()
    } catch (err) {
      console.error('Failed to switch user:', err)
      setError('Failed to switch user account.')
    }
  }

  function handleSwitchBack(): void {
    localStorage.removeItem('switchedUserId')
    setSwitchedUserId('')
    setSwitchedUser(null)
    setSuccess('Switched back to default account context.')
    window.location.reload()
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

  function openSharePointFolder(): void {
    const sharepointUrl = sharePointFolderUrls?.docxFolderUrl
    if (!sharepointUrl) {
      setError('SharePoint folder URL is not available. Please refresh and try again.')
      return
    }
    safeOpenUrl(sharepointUrl)
  }

  function openPdfSharePointFolder(): void {
    const pdfSharepointUrl = sharePointFolderUrls?.pdfFolderUrl
    if (!pdfSharepointUrl) {
      setError('PDF SharePoint folder URL is not available. Please refresh and try again.')
      return
    }
    safeOpenUrl(pdfSharepointUrl)
  }

  async function handleCreateOrPromote(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (!currentUser?.id) return

    try {
      setSaving(true)
      setError('')
      setSuccess('')

      await axios.post('/api/users', {
        userId: currentUser.id,
        name,
        email,
        role,
        department,
      })

      setSuccess('User saved successfully.')
      setName('')
      setEmail('')
      setDepartment('')
      setRole('approver')
      await fetchUsers(currentUser.id)
    } catch (err) {
      console.error('Failed to create/update user:', err)
      setError('Failed to save user. Check role permissions and email format.')
    } finally {
      setSaving(false)
    }
  }

  async function handleRoleChange(targetUserId: string, nextRole: Role): Promise<void> {
    if (!currentUser?.id) return
    try {
      setError('')
      setSuccess('')
      await axios.put(`/api/users/${targetUserId}/role`, {
        userId: currentUser.id,
        role: nextRole,
      })
      setSuccess('User role updated.')
      await fetchUsers(currentUser.id)
    } catch (err) {
      console.error('Failed to update role:', err)
      setError('Failed to update role. This action may require admin privileges.')
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-cyan-700"></div>
      </div>
    )
  }

  if (authorized === false) {
    return (
      <div className="glass-card rounded-3xl p-10 text-center max-w-3xl mx-auto">
        <ShieldCheck className="w-12 h-12 text-rose-400 mx-auto mb-4" />
        <h2 className="text-xl font-bold text-slate-900 mb-2">Access Restricted</h2>
        <p className="text-slate-500">
          Only approvers and admins can manage user access.
        </p>
        {switchedUserId && (
          <button
            onClick={handleSwitchBack}
            className="mt-6 inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-amber-600 text-white hover:bg-amber-700"
          >
            <LogOut className="w-4 h-4" /> Switch Back To Default Context
          </button>
        )}
      </div>
    )
  }

  const canAssignAdmin = currentUser?.role === 'admin'
  return (
    <div className="space-y-6">
      {/* User Switcher Section */}
      {switchedUser && (
        <section className="glass-card rounded-3xl p-6 lg:p-8 border-l-4 border-amber-400 bg-amber-50">
          <div className="flex items-center justify-between">
            <div>
              <div className="flex items-center gap-2 mb-2">
                <UserCheck className="w-5 h-5 text-amber-600" />
                <p className="text-sm font-medium text-amber-700 uppercase tracking-wide">Viewing As</p>
              </div>
              <h3 className="text-lg font-bold text-slate-900">{switchedUser.name}</h3>
              <p className="text-sm text-slate-600 mt-1">
                Role: <span className="font-semibold">{switchedUser.role}</span>
                {switchedUser.department && ` • Department: ${switchedUser.department}`}
              </p>
            </div>
            <button
              onClick={handleSwitchBack}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-amber-600 text-white hover:bg-amber-700 font-medium"
            >
              <LogOut className="w-4 h-4" /> Switch Back
            </button>
          </div>
        </section>
      )}

      {/* User Switcher Selector */}
      <section className="glass-card rounded-3xl p-6 lg:p-8">
        <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-2">
              <div className="flex items-center gap-2 mb-1">
                <UserCheck className="w-4 h-4 text-cyan-600" />
                Switch User Account (for testing)
              </div>
            </label>
            <p className="text-sm text-slate-500">
              Temporarily view the system as another user to test their permissions and roles.
            </p>
          </div>
          <select
            value={switchedUserId || '__default__'}
            onChange={(e) => handleSwitchUser(e.target.value)}
            className="px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-cyan-600 focus:border-cyan-600 bg-white min-w-xs"
          >
            <option value="__default__">Default account context</option>
            <optgroup label="Switch to another user:">
              {users.map((user) => (
                  <option key={user.id} value={user.id}>
                    {user.name} — {user.role} {user.department ? `(${user.department})` : ''}
                  </option>
                ))}
            </optgroup>
          </select>
        </div>
      </section>

      {/* Create/Promote Users Section */}
      <section className="glass-card rounded-3xl p-6 lg:p-8">
        <div className="flex items-center justify-between mb-6">
          <div>
            <h1 className="text-3xl font-bold text-slate-900">User Management</h1>
            <p className="text-slate-600 mt-1">Add approvers/admins and update existing user roles</p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => currentUser?.id && fetchUsers(currentUser.id)}
              className="inline-flex items-center gap-2 px-3 py-2 rounded-lg bg-cyan-700 text-white hover:bg-cyan-800"
            >
              <RefreshCw className="w-4 h-4" /> Refresh
            </button>
            <button
              onClick={openSharePointFolder}
              className="inline-flex items-center gap-2 px-3 py-2 rounded-lg bg-purple-700 text-white hover:bg-purple-800"
              title="View all uploaded sign-off documents in SharePoint"
            >
              <Share2 className="w-4 h-4" /> SharePoint Folder
            </button>
            <button
              onClick={openPdfSharePointFolder}
              className="inline-flex items-center gap-2 px-3 py-2 rounded-lg bg-indigo-700 text-white hover:bg-indigo-800"
              title="View all uploaded sign-off PDFs in SharePoint"
            >
              <Share2 className="w-4 h-4" /> PDF SharePoint Folder
            </button>
          </div>
        </div>

        {error && (
          <div className="mb-4 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-rose-700">{error}</div>
        )}
        {success && (
          <div className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-emerald-700">{success}</div>
        )}

        <form onSubmit={handleCreateOrPromote} className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-3">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Full name"
            className="px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-cyan-600 focus:border-cyan-600"
            required
          />
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="Email"
            className="px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-cyan-600 focus:border-cyan-600"
            required
          />
          <input
            value={department}
            onChange={(e) => setDepartment(e.target.value)}
            placeholder="Department (optional)"
            className="px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-cyan-600 focus:border-cyan-600"
          />
          <select
            value={role}
            onChange={(e) => setRole(e.target.value as Role)}
            className="px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-cyan-600 focus:border-cyan-600"
          >
            {roleOptions
              .filter((option) => canAssignAdmin || option.value !== 'admin')
              .map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
          </select>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-cyan-700 text-white hover:bg-cyan-800 disabled:opacity-60"
          >
            <UserPlus className="w-4 h-4" /> {saving ? 'Saving...' : 'Add / Promote'}
          </button>
        </form>
      </section>

      <section className="surface-card rounded-2xl p-5">
        <div className="flex items-center gap-2 mb-4">
          <Users className="w-5 h-5 text-cyan-700" />
          <h2 className="text-lg font-semibold text-slate-900">Existing Users</h2>
        </div>

        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead>
              <tr className="text-left text-slate-500 border-b border-slate-200">
                <th className="py-2 pr-4">Name</th>
                <th className="py-2 pr-4">Email</th>
                <th className="py-2 pr-4">Department</th>
                <th className="py-2 pr-4">Role</th>
              </tr>
            </thead>
            <tbody>
              {users.map((user) => {
                const roleBlocked = currentUser?.role === 'approver' && (user.role === 'admin' || user.id === currentUser.id)
                return (
                  <tr key={user.id} className="border-b border-slate-100">
                    <td className="py-3 pr-4 text-slate-900">{user.name}</td>
                    <td className="py-3 pr-4 text-slate-700">{user.email}</td>
                    <td className="py-3 pr-4 text-slate-700">{user.department || '-'}</td>
                    <td className="py-3 pr-4">
                      <select
                        value={user.role}
                        onChange={(e) => handleRoleChange(user.id, e.target.value as Role)}
                        disabled={roleBlocked}
                        className="px-2 py-1.5 border border-slate-300 rounded-md disabled:bg-slate-100"
                      >
                        {roleOptions
                          .filter((option) => canAssignAdmin || option.value !== 'admin')
                          .map((option) => (
                            <option key={option.value} value={option.value}>{option.label}</option>
                          ))}
                      </select>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  )
}
