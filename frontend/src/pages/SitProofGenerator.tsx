import { useMemo, useState } from 'react'
import axios from 'axios'
import { FileUp, Files, Download, Link as LinkIcon, CheckCircle2, Loader2 } from 'lucide-react'

type UploadResult = {
  success: boolean
  reportGenerated: boolean
  reportName: string
  reportDownloadUrl: string
  jiraId?: string | null
  jiraUrl?: string | null
  jiraAttachmentUploaded?: boolean
  error?: string
}

export default function SitProofGenerator() {
  const [requirementDocument, setRequirementDocument] = useState<File | null>(null)
  const [evidenceFiles, setEvidenceFiles] = useState<File[]>([])
  const [uploading, setUploading] = useState(false)
  const [result, setResult] = useState<UploadResult | null>(null)
  const [error, setError] = useState<string | null>(null)

  const totalEvidenceSizeMb = useMemo(() => {
    const size = evidenceFiles.reduce((sum, file) => sum + file.size, 0)
    return (size / (1024 * 1024)).toFixed(2)
  }, [evidenceFiles])

  async function handleGenerate() {
    setResult(null)
    setError(null)

    if (!requirementDocument) {
      setError('Please upload one requirement document (.docx, .txt, or .xlsx).')
      return
    }

    if (evidenceFiles.length === 0) {
      setError('Please upload at least one evidence file (.docx or image).')
      return
    }

    const formData = new FormData()
    formData.append('requirementDocument', requirementDocument)
    for (const file of evidenceFiles) {
      formData.append('evidenceFiles', file)
    }

    try {
      setUploading(true)
      const response = await axios.post<UploadResult>('/api/sit-proof/upload', formData, {
        headers: {
          'Content-Type': 'multipart/form-data',
        },
      })
      setResult(response.data)
    } catch (err) {
      if (axios.isAxiosError(err)) {
        setError(String(err.response?.data?.error || 'Failed to generate SIT proof report'))
      } else {
        setError('Failed to generate SIT proof report')
      }
    } finally {
      setUploading(false)
    }
  }

  async function handleDownload() {
    if (!result?.reportDownloadUrl || !result.reportName) {
      return
    }

    try {
      const response = await axios.get(result.reportDownloadUrl, { responseType: 'blob' })
      const url = window.URL.createObjectURL(new Blob([response.data]))
      const link = document.createElement('a')
      link.href = url
      link.setAttribute('download', result.reportName)
      document.body.appendChild(link)
      link.click()
      link.parentNode?.removeChild(link)
      window.URL.revokeObjectURL(url)
    } catch {
      setError('Failed to download the generated report')
    }
  }

  return (
    <div className="space-y-6 fade-in">
      <section className="glass-card rounded-3xl p-6 lg:p-8 soft-grid">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <p className="inline-flex items-center rounded-full px-3 py-1 text-xs font-semibold uppercase tracking-wide brand-chip mb-3">
              SIT Workspace
            </p>
            <h1 className="text-3xl lg:text-4xl font-bold text-slate-900">SIT Proof Generator</h1>
            <p className="text-slate-600 mt-1">Upload requirement and evidence documents to generate SIT proof and update Jira</p>
          </div>
          <div className="surface-card rounded-xl px-4 py-3">
            <p className="text-xs uppercase tracking-wide text-slate-500">Selected Evidence</p>
            <p className="text-2xl font-bold text-slate-900">{evidenceFiles.length}</p>
            <p className="text-xs text-slate-500">{totalEvidenceSizeMb} MB total</p>
          </div>
        </div>
      </section>

      <div className="surface-card rounded-2xl p-5 space-y-6">
        <div className="space-y-2">
          <label className="text-sm font-semibold text-slate-800">Requirement Document</label>
          <p className="text-xs text-slate-500">Supported: .docx, .txt, .xlsx</p>
          <label className="flex items-center gap-3 border border-dashed border-slate-300 rounded-xl p-4 bg-slate-50 hover:bg-slate-100 cursor-pointer">
            <FileUp className="w-5 h-5 text-cyan-700" />
            <span className="text-sm text-slate-700 truncate">
              {requirementDocument ? requirementDocument.name : 'Choose requirement document'}
            </span>
            <input
              type="file"
              className="hidden"
              accept=".docx,.txt,.xlsx"
              onChange={(e) => setRequirementDocument(e.target.files?.[0] || null)}
              disabled={uploading}
            />
          </label>
        </div>

        <div className="space-y-2">
          <label className="text-sm font-semibold text-slate-800">Evidence Files</label>
          <p className="text-xs text-slate-500">Supported: .docx, .png, .jpg, .jpeg, .webp, .bmp, .gif, .tiff</p>
          <label className="flex items-center gap-3 border border-dashed border-slate-300 rounded-xl p-4 bg-slate-50 hover:bg-slate-100 cursor-pointer">
            <Files className="w-5 h-5 text-cyan-700" />
            <span className="text-sm text-slate-700 truncate">Choose one or more evidence files</span>
            <input
              type="file"
              className="hidden"
              multiple
              accept=".docx,.png,.jpg,.jpeg,.webp,.bmp,.gif,.tiff"
              onChange={(e) => setEvidenceFiles(Array.from(e.target.files || []))}
              disabled={uploading}
            />
          </label>
          {evidenceFiles.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-white p-3 max-h-48 overflow-auto">
              {evidenceFiles.map((file, idx) => (
                <p key={`${file.name}-${idx}`} className="text-sm text-slate-700 truncate">{file.name}</p>
              ))}
            </div>
          )}
        </div>

        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            onClick={handleGenerate}
            disabled={uploading}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-cyan-700 text-white font-semibold hover:bg-cyan-800 disabled:opacity-60"
          >
            {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
            {uploading ? 'Generating...' : 'Generate SIT Proof'}
          </button>
          <button
            type="button"
            onClick={() => {
              setRequirementDocument(null)
              setEvidenceFiles([])
              setResult(null)
              setError(null)
            }}
            disabled={uploading}
            className="px-5 py-2.5 rounded-xl border border-slate-300 text-slate-700 font-semibold hover:bg-slate-50 disabled:opacity-60"
          >
            Clear
          </button>
        </div>

        {error && (
          <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">
            {error}
          </div>
        )}

        {result?.success && (
          <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 space-y-2">
            <p className="text-sm font-semibold text-emerald-800">SIT proof report generated successfully.</p>
            <p className="text-sm text-emerald-700">Report: {result.reportName}</p>
            {result.jiraId && (
              <p className="text-sm text-emerald-700">Jira Story: {result.jiraId}</p>
            )}
            {typeof result.jiraAttachmentUploaded === 'boolean' && (
              <p className="text-sm text-emerald-700">
                Jira updated: {result.jiraAttachmentUploaded ? 'Attachment/comment posted' : 'Skipped or failed'}
              </p>
            )}
            <div className="flex flex-wrap gap-3 pt-1">
              <button
                type="button"
                onClick={handleDownload}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-700 text-white font-semibold hover:bg-emerald-800"
              >
                <Download className="w-4 h-4" /> Download Report
              </button>
              {result.jiraUrl && (
                <a
                  href={result.jiraUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-emerald-300 text-emerald-800 font-semibold hover:bg-emerald-100"
                >
                  <LinkIcon className="w-4 h-4" /> Open Jira
                </a>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
