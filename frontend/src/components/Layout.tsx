import { ReactNode, useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { LayoutDashboard, FileCheck, ClipboardCheck, Send, ChartNoAxesCombined, ShieldCheck, UserCheck, LogOut, Signature, FolderKanban } from 'lucide-react'
import axios from 'axios'

interface LayoutProps {
  children: ReactNode
}

export default function Layout({ children }: LayoutProps) {
  const location = useLocation()
  const [currentUser, setCurrentUser] = useState<{ name?: string; email?: string; role?: string } | null>(null)
  const [switchedUser, setSwitchedUser] = useState<{ name?: string; email?: string; role?: string } | null>(null)
  const [signatureModalOpen, setSignatureModalOpen] = useState(false)
  const [signatureDraft, setSignatureDraft] = useState('')
  const [signatureLoading, setSignatureLoading] = useState(false)
  const [signatureSaving, setSignatureSaving] = useState(false)
  const [signatureMessage, setSignatureMessage] = useState<string | null>(null)

  function handleSwitchBackToDefaultContext() {
    window.localStorage.removeItem('switchedUserId')
    setSwitchedUser(null)
    window.location.reload()
  }

  useEffect(() => {
    const loadUser = async () => {
      try {
        const response = await axios.get('/api/users/me')
        setCurrentUser(response.data || null)

        // Check for switched user in localStorage
        const switchedUserId = localStorage.getItem('switchedUserId')
        if (switchedUserId) {
          try {
            const switchedResponse = await axios.get(`/api/users/${switchedUserId}/details`)
            setSwitchedUser(switchedResponse.data || null)
          } catch (err) {
            console.error('Failed to load switched user:', err)
            localStorage.removeItem('switchedUserId')
            setSwitchedUser(null)
          }
        } else {
          setSwitchedUser(null)
        }
      } catch (err) {
        console.error('Failed to load user:', err)
        setCurrentUser(null)
        setSwitchedUser(null)
      }
    }

    loadUser()
    // Listen for storage changes (for switching in another tab)
    window.addEventListener('storage', loadUser)
    return () => window.removeEventListener('storage', loadUser)
  }, [])

  useEffect(() => {
    if (!signatureModalOpen) {
      return
    }

    const loadSignature = async () => {
      try {
        setSignatureLoading(true)
        setSignatureMessage(null)
        const response = await axios.get('/api/users/me/signature')
        setSignatureDraft(String(response.data?.signature || ''))
      } catch (err) {
        console.error('Failed to load signature:', err)
        if (axios.isAxiosError(err)) {
          setSignatureMessage(String(err.response?.data?.error || 'Failed to load signature'))
        } else {
          setSignatureMessage('Failed to load signature')
        }
      } finally {
        setSignatureLoading(false)
      }
    }

    loadSignature()
  }, [signatureModalOpen])

  async function handleSaveSignature() {
    try {
      setSignatureSaving(true)
      setSignatureMessage(null)
      await axios.put('/api/users/me/signature', { signature: signatureDraft })
      setSignatureMessage('Signature saved successfully')
    } catch (err) {
      console.error('Failed to save signature:', err)
      if (axios.isAxiosError(err)) {
        setSignatureMessage(String(err.response?.data?.error || 'Failed to save signature'))
      } else {
        setSignatureMessage('Failed to save signature')
      }
    } finally {
      setSignatureSaving(false)
    }
  }

  const navItems = [
    { path: '/', label: 'Dashboard', icon: LayoutDashboard },
    { path: '/executive', label: 'Executive Dashboard', icon: ChartNoAxesCombined },
    { path: '/tracker', label: 'Approval Tracker', icon: ClipboardCheck },
    { path: '/submissions', label: 'My Submissions', icon: Send },
    { path: '/sit-proof', label: 'SIT Proof', icon: FolderKanban },
    { path: '/users', label: 'User Management', icon: ShieldCheck },
  ]

  return (
    <div className="min-h-screen text-slate-900">
      <header className="lg:hidden sticky top-0 z-40 px-4 py-3 border-b border-slate-200/70 bg-white/85 backdrop-blur-md">
        <div className="flex items-center gap-2">
          <div className="h-10 w-10 rounded-xl bg-cyan-700/10 text-cyan-700 flex items-center justify-center">
            <FileCheck className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-base font-bold leading-tight">Audit Artifacts</h1>
            <p className="text-xs text-slate-500">Automation System</p>
          </div>
        </div>
        {currentUser?.email && (
          <div className="mt-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5">
            {switchedUser ? (
              <>
                <p className="text-[11px] text-slate-500">Viewing as</p>
                <p className="text-xs font-semibold text-amber-700">{switchedUser.name || switchedUser.email}</p>
                <p className="text-[11px] text-slate-500">
                  {switchedUser.email} • {String(switchedUser.role || '').toLowerCase() || 'unknown'}
                </p>
                <button
                  onClick={handleSwitchBackToDefaultContext}
                  className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 hover:text-amber-800"
                >
                  <LogOut className="w-3 h-3" /> Switch Back
                </button>
                <button
                  onClick={() => setSignatureModalOpen(true)}
                  className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-cyan-700 hover:text-cyan-800"
                >
                  <Signature className="w-3 h-3" /> Edit Signature
                </button>
              </>
            ) : (
              <>
                <p className="text-[11px] text-slate-500">Using app as</p>
                <p className="text-xs font-semibold text-slate-800">{currentUser.name || currentUser.email}</p>
                <p className="text-[11px] text-slate-500">{currentUser.email} • {String(currentUser.role || '').toLowerCase() || 'unknown'}</p>
                <button
                  onClick={() => setSignatureModalOpen(true)}
                  className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-cyan-700 hover:text-cyan-800"
                >
                  <Signature className="w-3 h-3" /> Edit Signature
                </button>
              </>
            )}
          </div>
        )}
      </header>

      <div className="flex min-h-screen">
        {/* Desktop Sidebar */}
        <aside className="hidden lg:flex w-72 p-4">
          <div className="glass-card w-full rounded-3xl p-6 sticky top-4 h-[calc(100vh-2rem)]">
            <div className="flex items-center gap-3 mb-8">
              <div className="h-12 w-12 rounded-2xl bg-cyan-700/10 text-cyan-700 flex items-center justify-center">
                <FileCheck className="w-7 h-7" />
              </div>
              <div>
                <h1 className="text-lg font-bold text-slate-900">Audit Artifacts</h1>
                <p className="text-xs text-slate-500">Automation System</p>
              </div>
            </div>
            {currentUser?.email && (
              <div className={`mb-6 rounded-xl border px-3 py-2 ${
                switchedUser
                  ? 'border-amber-300 bg-amber-50'
                  : 'border-slate-200 bg-white/70'
              }`}>
                {switchedUser ? (
                  <>
                    <div className="flex items-center gap-1.5 mb-1">
                      <UserCheck className="w-3 h-3 text-amber-600" />
                      <p className="text-[11px] text-amber-700 font-medium">Viewing as</p>
                    </div>
                    <p className="text-sm font-semibold text-amber-900 truncate">{switchedUser.name || switchedUser.email}</p>
                    <p className="text-xs text-amber-700 truncate">{switchedUser.email}</p>
                    <p className="text-xs text-amber-600 font-medium mt-0.5">Role: {String(switchedUser.role || '').toLowerCase() || 'unknown'}</p>
                    <button
                      onClick={handleSwitchBackToDefaultContext}
                      className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 hover:text-amber-800"
                    >
                      <LogOut className="w-3 h-3" /> Switch Back
                    </button>
                    <button
                      onClick={() => setSignatureModalOpen(true)}
                      className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-cyan-700 hover:text-cyan-800"
                    >
                      <Signature className="w-3 h-3" /> Edit Signature
                    </button>
                  </>
                ) : (
                  <>
                    <p className="text-[11px] text-slate-500">Using app as</p>
                    <p className="text-sm font-semibold text-slate-900 truncate">{currentUser.name || currentUser.email}</p>
                    <p className="text-xs text-slate-500 truncate">{currentUser.email}</p>
                    <p className="text-xs text-cyan-700 font-medium mt-0.5">Role: {String(currentUser.role || '').toLowerCase() || 'unknown'}</p>
                    <button
                      onClick={() => setSignatureModalOpen(true)}
                      className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-cyan-700 hover:text-cyan-800"
                    >
                      <Signature className="w-3 h-3" /> Edit Signature
                    </button>
                  </>
                )}
              </div>
            )}
            <nav className="space-y-2">
              {navItems.map((item) => {
                const Icon = item.icon
                const isActive = location.pathname === item.path
                return (
                  <Link
                    key={item.path}
                    to={item.path}
                    className={`group flex items-center gap-3 px-4 py-3 rounded-xl transition-all ${
                      isActive
                        ? 'bg-cyan-700 text-white shadow-lg shadow-cyan-700/25'
                        : 'text-slate-600 hover:bg-white hover:text-slate-900'
                    }`}
                  >
                    <Icon className={`w-5 h-5 ${isActive ? 'text-white' : 'text-slate-500 group-hover:text-cyan-700'}`} />
                    <span className="font-medium">{item.label}</span>
                  </Link>
                )
              })}
            </nav>
          </div>
        </aside>

        {/* Main content */}
        <main className="flex-1 p-4 pb-24 lg:pb-8 lg:p-8">
          <div className="fade-in">{children}</div>
        </main>
      </div>

      {/* Mobile bottom nav */}
      <nav className="lg:hidden fixed bottom-0 left-0 right-0 z-50 border-t border-slate-200 bg-white/95 backdrop-blur-md">
        <div className="grid grid-cols-6">
          {navItems.map((item) => {
            const Icon = item.icon
            const isActive = location.pathname === item.path
            return (
              <Link
                key={item.path}
                to={item.path}
                className={`py-2.5 flex flex-col items-center justify-center gap-1 text-[11px] font-medium ${
                  isActive ? 'text-cyan-700' : 'text-slate-500'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span>{item.label.split(' ')[0]}</span>
              </Link>
            )
          })}
        </div>
      </nav>

      {signatureModalOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/40 p-4">
          <div className="w-full max-w-2xl rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-bold text-slate-900">Email Signature</h2>
              <button
                onClick={() => setSignatureModalOpen(false)}
                className="text-sm font-medium text-slate-500 hover:text-slate-700"
              >
                Close
              </button>
            </div>

            <p className="text-sm text-slate-600 mb-3">
              This signature will be included in sign-off emails sent by the current account context.
            </p>

            <textarea
              value={signatureDraft}
              onChange={(e) => setSignatureDraft(e.target.value)}
              rows={8}
              disabled={signatureLoading || signatureSaving}
              placeholder={'Best regards,\nYour Name\nRole\nTeam'}
              className="w-full rounded-xl border border-slate-300 p-3 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-cyan-600 disabled:bg-slate-100"
            />

            <p className="text-xs text-slate-500 mt-2">Up to 4000 characters. Line breaks are preserved.</p>

            {signatureMessage && (
              <p className="text-sm mt-3 text-slate-700">{signatureMessage}</p>
            )}

            <div className="mt-4 flex justify-end gap-2">
              <button
                onClick={() => setSignatureModalOpen(false)}
                className="px-4 py-2 rounded-xl border border-slate-300 text-slate-700 hover:bg-slate-50"
                disabled={signatureSaving}
              >
                Cancel
              </button>
              <button
                onClick={handleSaveSignature}
                className="px-4 py-2 rounded-xl bg-cyan-700 text-white hover:bg-cyan-800 disabled:opacity-60"
                disabled={signatureLoading || signatureSaving}
              >
                {signatureSaving ? 'Saving...' : 'Save Signature'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
