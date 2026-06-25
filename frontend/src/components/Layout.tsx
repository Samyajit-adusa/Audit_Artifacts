import { ReactNode, useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { LayoutDashboard, FileCheck, ClipboardCheck, Send, ChartNoAxesCombined, ShieldCheck, UserCheck, LogOut } from 'lucide-react'
import axios from 'axios'

interface LayoutProps {
  children: ReactNode
}

export default function Layout({ children }: LayoutProps) {
  const location = useLocation()
  const [currentUser, setCurrentUser] = useState<{ name?: string; email?: string; role?: string } | null>(null)
  const [switchedUser, setSwitchedUser] = useState<{ name?: string; email?: string; role?: string } | null>(null)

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

  const navItems = [
    { path: '/', label: 'Dashboard', icon: LayoutDashboard },
    { path: '/executive', label: 'Executive Dashboard', icon: ChartNoAxesCombined },
    { path: '/tracker', label: 'Approval Tracker', icon: ClipboardCheck },
    { path: '/submissions', label: 'My Submissions', icon: Send },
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
            <h1 className="text-base font-bold leading-tight">QA Sign-Off</h1>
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
              </>
            ) : (
              <>
                <p className="text-[11px] text-slate-500">Using app as</p>
                <p className="text-xs font-semibold text-slate-800">{currentUser.name || currentUser.email}</p>
                <p className="text-[11px] text-slate-500">{currentUser.email} • {String(currentUser.role || '').toLowerCase() || 'unknown'}</p>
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
                <h1 className="text-lg font-bold text-slate-900">QA Sign-Off</h1>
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
                  </>
                ) : (
                  <>
                    <p className="text-[11px] text-slate-500">Using app as</p>
                    <p className="text-sm font-semibold text-slate-900 truncate">{currentUser.name || currentUser.email}</p>
                    <p className="text-xs text-slate-500 truncate">{currentUser.email}</p>
                    <p className="text-xs text-cyan-700 font-medium mt-0.5">Role: {String(currentUser.role || '').toLowerCase() || 'unknown'}</p>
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
        <div className="grid grid-cols-5">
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
    </div>
  )
}
