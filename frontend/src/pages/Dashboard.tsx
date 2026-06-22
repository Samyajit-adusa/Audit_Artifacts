import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { FolderOpen, FileCheck, Clock, CheckCircle, Filter } from 'lucide-react'
import axios from 'axios'

interface Project {
  id: string
  name: string
  prj_id: string
  description: string
  total_signoffs: number
  pending_approvals: number
}

// OBS → Project mapping
const OBS_MAPPING: Record<string, string[]> = {
  'Corporate Technology': ['PRJ00291', 'PRJ00968'],
  'Data & Analytics': [
    'PRJ01846', 'PRJ01847', 'PRJ01848', 'PRJ01854', 'PRJ01855',
    'PRJ01856', 'PRJ01861', 'PRJ01939', 'PRJ01486', 'PRJ01953',
    'PRJ01954', 'PRJ01974', 'PRJ02013', 'PRJ01853',
  ],
  'Tech Transformation': ['PRJ01248', 'PRJ00963'],
}

export default function Dashboard() {
  const [projects, setProjects] = useState<Project[]>([])
  const [loading, setLoading] = useState(true)
  const [selectedObs, setSelectedObs] = useState<string>('')
  const navigate = useNavigate()

  useEffect(() => {
    fetchProjects()
  }, [])

  async function fetchProjects() {
    try {
      const response = await axios.get('/api/projects')
      setProjects(response.data)
    } catch (error) {
      console.error('Failed to fetch projects:', error)
    } finally {
      setLoading(false)
    }
  }

  const filteredProjects = selectedObs
    ? projects.filter(p => {
        const prjIds = OBS_MAPPING[selectedObs] || []
        return prjIds.some(id => p.prj_id.includes(id))
      })
    : projects

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64 glass-card rounded-2xl">
        <div className="animate-spin rounded-full h-9 w-9 border-b-2 border-cyan-700"></div>
      </div>
    )
  }

  return (
    <div className="space-y-6 fade-in">
      <section className="glass-card rounded-3xl p-6 lg:p-8 soft-grid">
        <div className="mb-6 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <p className="inline-flex items-center rounded-full px-3 py-1 text-xs font-semibold uppercase tracking-wide brand-chip mb-3">
              Portfolio Workspace
            </p>
            <h1 className="text-3xl lg:text-4xl font-bold text-slate-900">Projects Dashboard</h1>
            <p className="text-slate-600 mt-2">Select a project to create a new sign-off document</p>
          </div>
          <div className="flex items-center gap-2 rounded-xl bg-white/80 border border-slate-200 px-3 py-2">
            <Filter className="w-4 h-4 text-slate-500" />
            <select
              value={selectedObs}
              onChange={(e) => setSelectedObs(e.target.value)}
              className="bg-transparent pr-8 py-1 text-sm text-slate-700 focus:outline-none"
            >
              <option value="">All OBS Units</option>
              {Object.keys(OBS_MAPPING).map(obs => (
                <option key={obs} value={obs}>OBS - {obs}</option>
              ))}
            </select>
          </div>
        </div>

        {/* Stats Summary */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 fade-in-delay">
          <div className="surface-card rounded-2xl p-4 elevate-hover">
            <div className="flex items-center gap-3">
              <div className="p-2.5 bg-cyan-700/10 rounded-xl">
                <FolderOpen className="w-5 h-5 text-cyan-700" />
              </div>
              <div>
                <p className="text-2xl font-extrabold text-slate-900">{filteredProjects.length}</p>
                <p className="text-sm text-slate-500">Total Projects</p>
              </div>
            </div>
          </div>
          <div className="surface-card rounded-2xl p-4 elevate-hover">
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-xl" style={{ backgroundColor: 'var(--warn-soft)' }}>
                <Clock className="w-5 h-5 text-amber-700" />
              </div>
              <div>
                <p className="text-2xl font-extrabold text-slate-900">
                  {filteredProjects.reduce((sum, p) => sum + (p.pending_approvals || 0), 0)}
                </p>
                <p className="text-sm text-slate-500">Pending Approvals</p>
              </div>
            </div>
          </div>
          <div className="surface-card rounded-2xl p-4 elevate-hover">
            <div className="flex items-center gap-3">
              <div className="p-2.5 bg-emerald-600/10 rounded-xl">
                <CheckCircle className="w-5 h-5 text-emerald-700" />
              </div>
              <div>
                <p className="text-2xl font-extrabold text-slate-900">
                  {filteredProjects.reduce((sum, p) => sum + (p.total_signoffs || 0), 0)}
                </p>
                <p className="text-sm text-slate-500">Total Sign-Offs</p>
              </div>
            </div>
          </div>
        </div>
      </section>

      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl font-bold text-slate-900">Project Catalog</h2>
          <p className="text-slate-600 mt-1">Choose any project tile to launch the sign-off workflow</p>
        </div>
      </div>

      {/* Project Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-4">
        {filteredProjects.map((project) => (
          <div
            key={project.id}
            className="surface-card rounded-2xl p-5 cursor-pointer group elevate-hover"
            onClick={() => navigate(`/signoff/new/${project.id}`)}
          >
            <div className="flex items-start justify-between mb-3">
              <div className="p-2.5 bg-cyan-700/10 rounded-xl group-hover:bg-cyan-700/20 transition-colors">
                <FileCheck className="w-5 h-5 text-cyan-700" />
              </div>
              {project.pending_approvals > 0 && (
                <span className="px-2 py-0.5 text-xs font-semibold bg-amber-100 text-amber-800 rounded-full">
                  {project.pending_approvals} pending
                </span>
              )}
            </div>
            <h3 className="font-semibold text-slate-900 mb-1 line-clamp-2">{project.name}</h3>
            <p className="text-sm text-slate-500 mb-3">{project.prj_id}</p>
            <div className="flex items-center justify-between text-xs text-slate-500">
              <span>{project.total_signoffs || 0} sign-offs</span>
              <span className="text-cyan-700 font-semibold group-hover:underline">New Sign-Off →</span>
            </div>
          </div>
        ))}
      </div>

      {filteredProjects.length === 0 && (
        <div className="text-center py-12 surface-card rounded-2xl">
          <FolderOpen className="w-12 h-12 text-slate-300 mx-auto mb-4" />
          <h3 className="text-lg font-medium text-slate-900 mb-2">No Projects Yet</h3>
          <p className="text-slate-500">Projects will appear here once configured by your admin.</p>
        </div>
      )}
    </div>
  )
}
