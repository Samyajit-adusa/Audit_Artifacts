import { useState, useEffect, useRef } from 'react'
import { useParams, useNavigate, useSearchParams } from 'react-router-dom'
import { ArrowLeft, ArrowRight, Loader2, CheckCircle, AlertCircle, Sparkles, ListChecks, ShieldCheck } from 'lucide-react'
import axios from 'axios'
import ApproverSelector from '../components/ApproverSelector'

interface JiraData {
  key: string
  summary: string
  projectName: string
  projectKey: string
  sprintName: string
  assignee?: string
  projectDescription?: string
  inScopeItems?: string
  testEvidences?: string
  defectSummary?: string
  defectMatrix: Record<string, { blocked: number; closed: number }>
  attachments: { filename: string; url: string }[]
  linkedDefects: { key: string; summary: string; priority: string; status: string }[]
}

interface MergedJiraData extends JiraData {
  storyKeys: string[]
}

interface Question {
  id: string
  category: string
  question: string
  type: 'text' | 'multiselect' | 'select' | 'textarea'
  options?: string[]
  fieldMapping: string
  required: boolean
  meta?: {
    source: 'ai' | 'fallback' | 'deterministic'
    generatedBy: string
    reason: string
    autoFilledFrom: 'none' | 'jira'
  }
}

interface QuestionGenerationSummary {
  totalExpectedFields: number
  autoFilledFromJira: number
  aiGeneratedQuestions: number
  fallbackQuestions: number
  deterministicQuestions: number
  aiCoveragePercent: number
}

interface Approver {
  id: string
  name: string
  email: string
  position: string
}

type WizardStep = 'jira' | 'questions' | 'approvers' | 'review' | 'complete'

interface PersistedWizardState {
  version: number
  savedAt: number
  step: WizardStep
  jiraUrl: string
  jiraData: JiraData | null
  fetchedStories: JiraData[]
  questions: Question[]
  questionSummary: QuestionGenerationSummary | null
  answers: Record<string, string | string[]>
  selectedApprovers: Approver[]
  ccEmailsInput: string
  documentOwnerMode: 'same-as-po' | 'na' | null
  selectedProjectId: string
}

const CATEGORY_LABELS: Record<string, string> = {
  project_info: 'Project Information',
  testing_phases: 'Testing Coverage',
  deliverables: 'Deliverables',
  scope: 'Scope Definition',
  sign_off_decision: 'Sign-Off Decision',
  issues: 'Outstanding Issues',
  comments: 'Additional Context',
  exit_criteria: 'Exit Criteria',
}

const SIGNOFF_RESPONSE_LABELS: Record<string, string> = {
  'Accepted Internally': 'QA Signed off and Accepted',
  'Not Accepted Internally': 'No QA Sign-off - Not Accepted until issues below are addressed',
  'Provisionally Accepted Internally': 'QA Sign-off Provisional - Accepted provided issues below are addressed',
}

const WIZARD_STATE_VERSION = 1
const WIZARD_STATE_TTL_MS = 6 * 60 * 60 * 1000

export default function SignOffWizard() {
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/i
  const { projectId } = useParams()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const prefillJira = searchParams.get('prefillJira') || ''
  const resubmitFrom = searchParams.get('resubmitFrom') || ''
  const isResubmissionFlow = !!resubmitFrom
  const [step, setStep] = useState<WizardStep>('jira')
  const [jiraUrl, setJiraUrl] = useState('')
  const [jiraData, setJiraData] = useState<JiraData | null>(null)
  const [jiraLoading, setJiraLoading] = useState(false)
  const [jiraError, setJiraError] = useState('')
  const [fetchedStories, setFetchedStories] = useState<JiraData[]>([])
  const [questions, setQuestions] = useState<Question[]>([])
  const [questionSummary, setQuestionSummary] = useState<QuestionGenerationSummary | null>(null)
  const [answers, setAnswers] = useState<Record<string, string | string[]>>({})
  const [selectedApprovers, setSelectedApprovers] = useState<Approver[]>([])
  const [generating, setGenerating] = useState(false)
  const [questionStepError, setQuestionStepError] = useState('')
  const [missingRequiredFields, setMissingRequiredFields] = useState<string[]>([])
  const [highlightedQuestionId, setHighlightedQuestionId] = useState<string>('')
  const [currentUserId, setCurrentUserId] = useState<string>('')
  const [resubmissionContextLoaded, setResubmissionContextLoaded] = useState(false)
  const [ccEmailsInput, setCcEmailsInput] = useState('')
  const [ccEmailsError, setCcEmailsError] = useState('')
  const [documentOwnerMode, setDocumentOwnerMode] = useState<'same-as-po' | 'na' | null>(null)
  const [projectIds, setProjectIds] = useState<Array<{ id: string; prj_id: string; label: string }>>([])
  const [selectedProjectId, setSelectedProjectId] = useState<string>('')
  const questionElementRefs = useRef<Record<string, HTMLDivElement | null>>({})
  const didRestoreRef = useRef(false)

  const wizardStorageKey = `signoff_wizard_state:${projectId || 'unknown'}:${resubmitFrom || 'new'}`

  useEffect(() => {
    axios.get('/api/users/me').then(res => setCurrentUserId(res.data.id)).catch(() => {})
  }, [])

  useEffect(() => {
    if (didRestoreRef.current) {
      return
    }
    didRestoreRef.current = true

    try {
      const raw = sessionStorage.getItem(wizardStorageKey)
      if (!raw) {
        return
      }

      const parsed = JSON.parse(raw) as PersistedWizardState
      const isExpired = Date.now() - Number(parsed.savedAt || 0) > WIZARD_STATE_TTL_MS
      if (parsed.version !== WIZARD_STATE_VERSION || isExpired) {
        sessionStorage.removeItem(wizardStorageKey)
        return
      }

      setStep(parsed.step || 'jira')
      setJiraUrl(String(parsed.jiraUrl || ''))
      setJiraData(parsed.jiraData || null)
      setFetchedStories(Array.isArray(parsed.fetchedStories) ? parsed.fetchedStories : [])
      setQuestions(Array.isArray(parsed.questions) ? parsed.questions : [])
      setQuestionSummary(parsed.questionSummary || null)
      setAnswers(parsed.answers && typeof parsed.answers === 'object' ? parsed.answers : {})
      setSelectedApprovers(Array.isArray(parsed.selectedApprovers) ? parsed.selectedApprovers : [])
      setCcEmailsInput(String(parsed.ccEmailsInput || ''))
      setDocumentOwnerMode(parsed.documentOwnerMode || null)
      setSelectedProjectId(String(parsed.selectedProjectId || ''))
    } catch {
      sessionStorage.removeItem(wizardStorageKey)
    }
  }, [wizardStorageKey])

  // Fetch project IDs for dropdown
  useEffect(() => {
    axios
      .get('/api/projects/list/ids')
      .then((res) => {
        console.log('[SignOffWizard] Fetched project IDs:', res.data)
        setProjectIds(res.data || [])
      })
      .catch((err) => {
        console.error('Failed to fetch project IDs:', err)
      })
  }, [])

  useEffect(() => {
    if (prefillJira && !jiraUrl) {
      setJiraUrl(prefillJira)
    }
  }, [prefillJira, jiraUrl])

  useEffect(() => {
    if (!didRestoreRef.current) {
      return
    }

    const stateToPersist: PersistedWizardState = {
      version: WIZARD_STATE_VERSION,
      savedAt: Date.now(),
      step,
      jiraUrl,
      jiraData,
      fetchedStories,
      questions,
      questionSummary,
      answers,
      selectedApprovers,
      ccEmailsInput,
      documentOwnerMode,
      selectedProjectId,
    }

    try {
      sessionStorage.setItem(wizardStorageKey, JSON.stringify(stateToPersist))
    } catch {
      // Ignore storage errors (quota/privacy mode) and continue without persistence.
    }
  }, [
    wizardStorageKey,
    step,
    jiraUrl,
    jiraData,
    fetchedStories,
    questions,
    questionSummary,
    answers,
    selectedApprovers,
    ccEmailsInput,
    documentOwnerMode,
    selectedProjectId,
  ])

  useEffect(() => {
    if (!isResubmissionFlow || !resubmitFrom || !currentUserId) {
      return
    }

    axios
      .get(`/api/signoff/resubmission-context/${resubmitFrom}?userId=${currentUserId}`)
      .then((res) => {
        const approvers = Array.isArray(res.data?.approvers) ? res.data.approvers : []
        if (approvers.length > 0) {
          setSelectedApprovers(approvers)
        }
      })
      .catch((err) => {
        console.error('Failed to load resubmission context:', err)
      })
      .finally(() => {
        setResubmissionContextLoaded(true)
      })
  }, [isResubmissionFlow, resubmitFrom, currentUserId])

  const steps: { key: WizardStep; label: string }[] = isResubmissionFlow
    ? [
        { key: 'jira', label: 'Jira Integration' },
        { key: 'questions', label: 'AI Questions' },
        { key: 'review', label: 'Review & Generate' },
      ]
    : [
        { key: 'jira', label: 'Jira Integration' },
        { key: 'questions', label: 'AI Questions' },
        { key: 'approvers', label: 'Select Approvers' },
        { key: 'review', label: 'Review & Generate' },
      ]

  async function fetchJiraData() {
    if (!jiraUrl.trim()) return
    setJiraLoading(true)
    setJiraError('')

    try {
      // Support multiple story keys (comma or space separated)
      const keys = jiraUrl.split(/[,\s]+/).filter(k => k.trim())
      const results: JiraData[] = []

      for (const key of keys) {
        const response = await axios.post('/api/signoff/fetch-jira', {
          jiraStoryKeyOrUrl: key.trim(),
          projectId,
        })
        results.push(response.data)
      }

      setFetchedStories(results)

      // Merge multiple stories into a consolidated JiraData
      const merged = mergeJiraData(results)
      setJiraData(merged)
      // Generate only the questions required beyond Jira-backed fields.
      await loadQuestions(merged)
      setStep('questions')
    } catch (error) {
      const serverMessage = (error as { response?: { data?: { error?: string } } })?.response?.data?.error
      setJiraError(serverMessage || 'Failed to fetch from Jira. You can proceed with manual entry.')
      console.error(error)
    } finally {
      setJiraLoading(false)
    }
  }

  function mergeJiraData(stories: JiraData[]): JiraData {
    if (stories.length === 1) return stories[0]

    const first = stories[0]
    // Merge defect matrices
    const mergedMatrix: Record<string, { blocked: number; closed: number }> = {}
    for (const s of stories) {
      for (const [sev, counts] of Object.entries(s.defectMatrix || {})) {
        if (!mergedMatrix[sev]) mergedMatrix[sev] = { blocked: 0, closed: 0 }
        mergedMatrix[sev].blocked += counts.blocked
        mergedMatrix[sev].closed += counts.closed
      }
    }

    // Merge defects (deduplicate by key)
    const defectsMap = new Map<string, JiraData['linkedDefects'][0]>()
    for (const s of stories) {
      for (const d of (s.linkedDefects || [])) {
        defectsMap.set(d.key, d)
      }
    }

    // Merge attachments (deduplicate by filename)
    const attachMap = new Map<string, JiraData['attachments'][0]>()
    for (const s of stories) {
      for (const a of (s.attachments || [])) {
        attachMap.set(a.filename, a)
      }
    }

    return {
      key: stories.map(s => s.key).join(', '),
      summary: stories.map(s => s.summary).join(' | '),
      projectName: first.projectName,
      projectKey: first.projectKey,
      sprintName: first.sprintName,
      defectMatrix: mergedMatrix,
      attachments: Array.from(attachMap.values()),
      linkedDefects: Array.from(defectsMap.values()),
      // Carry through any extra fields from first story
      ...(Object.fromEntries(
        Object.entries(first).filter(([k]) =>
          !['key', 'summary', 'defectMatrix', 'attachments', 'linkedDefects'].includes(k)
        )
      )),
    } as JiraData
  }

  async function loadQuestions(jData?: JiraData): Promise<Question[]> {
    try {
      const response = await axios.post('/api/signoff/generate-questions', {
        jiraData: jData || jiraData || {},
      })
      const nextQuestions: Question[] = response.data.questions || []
      const nextSummary = response.data.aiSummary as QuestionGenerationSummary | undefined
      setQuestions(nextQuestions)
      setQuestionSummary(nextSummary || null)
      return nextQuestions
    } catch (error) {
      console.error('Failed to generate questions:', error)
      setQuestionSummary(null)
      return []
    }
  }

  function handleAnswerChange(questionId: string, value: string | string[]) {
    // Store by both question id and fieldMapping so formData can find it
    const question = questions.find(q => q.id === questionId)
    const fieldKey = question?.fieldMapping || questionId
    setAnswers(prev => ({
      ...prev,
      [questionId]: value,
      ...(question?.fieldMapping ? { [question.fieldMapping]: value } : {}),
    }))

    if (question?.required) {
      setMissingRequiredFields((prev) => prev.filter((field) => field !== questionId && field !== fieldKey))
      setQuestionStepError('')
    }
  }

  function isAnswerFilled(value: string | string[] | undefined): boolean {
    if (Array.isArray(value)) {
      return value.length > 0 && value.some((entry) => String(entry || '').trim() !== '')
    }
    return String(value || '').trim() !== ''
  }

  function validateQuestionsStep(): boolean {
    const missing = questions
      .filter((question) => question.required)
      .filter((question) => {
        const byField = answers[question.fieldMapping]
        const byQuestionId = answers[question.id]
        return !isAnswerFilled((byField as string | string[] | undefined) ?? (byQuestionId as string | string[] | undefined))
      })

    if (missing.length === 0) {
      setMissingRequiredFields([])
      setQuestionStepError('')
      return true
    }

    const identifiers = missing.flatMap((question) => [question.id, question.fieldMapping])
    setMissingRequiredFields(identifiers)
    setQuestionStepError('Complete all required fields before continuing to the next step.')

    const firstMissing = missing[0]
    const firstMissingElement = questionElementRefs.current[firstMissing.id]
    if (firstMissingElement) {
      firstMissingElement.scrollIntoView({ behavior: 'smooth', block: 'center' })
      setHighlightedQuestionId(firstMissing.id)
      window.setTimeout(() => {
        const focusTarget = firstMissingElement.querySelector('input, textarea, select, button') as HTMLElement | null
        focusTarget?.focus({ preventScroll: true })
      }, 220)
      window.setTimeout(() => {
        setHighlightedQuestionId((current) => (current === firstMissing.id ? '' : current))
      }, 1600)
    }

    return false
  }

  function handleQuestionsNext() {
    if (!validateQuestionsStep()) {
      return
    }

    const canReuseApprovers = isResubmissionFlow && selectedApprovers.length > 0
    setStep(canReuseApprovers ? 'review' : 'approvers')
  }

  function getQuestionAnswer(question: Question): string | string[] | undefined {
    const byField = answers[question.fieldMapping]
    const byQuestionId = answers[question.id]
    return (byField as string | string[] | undefined) ?? (byQuestionId as string | string[] | undefined)
  }

  function getQuestionAnswerAsArray(question: Question): string[] {
    const value = getQuestionAnswer(question)
    if (Array.isArray(value)) {
      return value
    }

    const text = String(value || '').trim()
    return text ? [text] : []
  }

  const requiredQuestionCount = questions.filter((q) => q.required).length
  const completedRequiredCount = questions.filter((q) => q.required && isAnswerFilled(getQuestionAnswer(q))).length
  const completionPercent = requiredQuestionCount > 0
    ? Math.round((completedRequiredCount / requiredQuestionCount) * 100)
    : 0
  const questionGroups = questions.reduce<Record<string, Question[]>>((acc, question) => {
    if (!acc[question.category]) {
      acc[question.category] = []
    }
    acc[question.category].push(question)
    return acc
  }, {})

  function buildFormDataFromCurrentInputs() {
    const getAnswer = (fieldMapping: string, fallbackQuestionId?: string) => {
      const fromField = answers[fieldMapping]
      if (fromField !== undefined && fromField !== null && fromField !== '') return fromField
      if (fallbackQuestionId) return answers[fallbackQuestionId]
      return undefined
    }

    const asText = (value: unknown, fallback = ''): string => {
      if (typeof value === 'string') return value
      if (Array.isArray(value)) return value.map((entry) => String(entry || '').trim()).filter(Boolean).join(', ')
      if (value === undefined || value === null) return fallback
      return String(value)
    }

    const asList = (value: unknown): string[] => {
      if (Array.isArray(value)) {
        return value.map((entry) => String(entry || '').trim()).filter(Boolean)
      }
      const text = String(value || '').trim()
      if (!text) return []
      return text.split(',').map((entry) => entry.trim()).filter(Boolean)
    }

    // Build full project title: "PRJ_ID_ ProjectName _ StorySummary"
    const storyShort = jiraData?.summary?.replace(/\s*-\s*QA Test Execution$/i, '') || ''
    const rawPrjId = asText(selectedProjectId || getAnswer('project_prj_id', 'q_project_prj_id') || jiraData?.projectKey || '')
    const prjMatch = String(rawPrjId || '').match(/PRJ\d+/i)
    const prjId = prjMatch ? prjMatch[0].toUpperCase() : rawPrjId
    const fullProjectTitle = prjId && jiraData?.projectName
      ? `${prjId}_ ${jiraData.projectName} _ ${storyShort}`
      : asText(answers['project_title'], '')

    return {
      projectTitle: fullProjectTitle,
      projectPrjId: prjId,
      projectReleaseName: asText(answers['release_name'], jiraData?.projectName || ''),
      sprintName: asText(jiraData?.sprintName || getAnswer('sprint_name') || ''),
      projectDescription: asText(jiraData?.projectDescription || answers['project_description'] || ''),
      applicationsUnderTest: asList(getAnswer('applications_under_test', 'q_applications')),
      testingPhases: buildTestingPhases(asList(getAnswer('testing_phases', 'q_testing_phases'))),
      deliverablesCompleted: [asText(getAnswer('deliverables_completed', 'q_deliverables') || jiraData?.inScopeItems || '')],
      inScopeItems: asText(jiraData?.inScopeItems || getAnswer('in_scope_items', 'q_in_scope') || ''),
      outOfScopeItems: asText(getAnswer('out_of_scope_items', 'q_out_scope') || 'NA'),
      signoffResponse: asText(getAnswer('signoff_response', 'q_signoff_response') || 'QA Signed off and Accepted'),
      outstandingIssues: asText(getAnswer('outstanding_issues', 'q_outstanding') || 'N/A'),
      additionalComments: asText(getAnswer('additional_comments', 'q_comments') || 'NA'),
      exitCriteria: buildExitCriteria(jiraData),
      defectMatrix: jiraData?.defectMatrix || { critical: { blocked: 0, closed: 0 }, major: { blocked: 0, closed: 0 }, medium: { blocked: 0, closed: 0 }, minor: { blocked: 0, closed: 0 }, trivial: { blocked: 0, closed: 0 } },
      testEvidences: jiraData?.attachments?.map(a => a.filename).join(', ') || jiraData?.testEvidences || '',
      testEvidenceLinks: jiraData?.attachments?.map(a => ({ label: a.filename, url: a.url })) || [],
      testEvidenceFile: '',
      defectSummary: jiraData?.defectSummary || 'NA',
      executionReportLink: '',
      preparedBy: asText(getAnswer('prepared_by', 'q_prepared_by') || ''),
      preparedDate: new Date().toLocaleDateString('en-US'),
      storyName: asText(getAnswer('reference_document_title', 'q_reference_document_title') || 'NA'),
      storyOwner: jiraData?.assignee || '',
      documentOwner: documentOwnerMode === 'same-as-po' ? asText(getAnswer('product_owner', 'q_product_owner') || '') : documentOwnerMode === 'na' ? '' : asText(getAnswer('document_owner', 'q_document_owner') || 'NA'),
      productOwner: asText(getAnswer('product_owner', 'q_product_owner') || ''),
      scrumMaster: asText(getAnswer('scrum_master', 'q_scrum_master') || ''),
      version: '0.1',
      author: asText(getAnswer('prepared_by', 'q_prepared_by') || ''),
      date: new Date().toLocaleDateString('en-US'),
    }
  }

  function toDisplayValue(value: unknown): string {
    if (value === undefined || value === null) return 'Not provided'
    if (Array.isArray(value)) {
      const compact = value.map((entry) => String(entry || '').trim()).filter(Boolean)
      return compact.length > 0 ? compact.join(', ') : 'Not provided'
    }
    const text = String(value).trim()
    return text || 'Not provided'
  }

  const shouldBuildReviewData = step === 'review'
  const reviewFormData = shouldBuildReviewData ? buildFormDataFromCurrentInputs() : undefined
  const enabledTestingPhases = shouldBuildReviewData && reviewFormData
    ? Object.entries(reviewFormData.testingPhases || {})
        .filter(([, enabled]) => enabled)
        .map(([phase]) => phase)
    : []

  async function handleGenerate() {
    setGenerating(true)
    try {
      const parsedCcEmails = ccEmailsInput
        .split(/[\n,;]+/)
        .map((entry) => entry.trim().toLowerCase())
        .filter(Boolean)
      const uniqueCcEmails = Array.from(new Set(parsedCcEmails))
      const invalidCc = uniqueCcEmails.filter((email) => !emailRegex.test(email))

      if (invalidCc.length > 0) {
        setCcEmailsError(`Invalid CC email(s): ${invalidCc.slice(0, 5).join(', ')}`)
        setGenerating(false)
        return
      }

      if (uniqueCcEmails.length > 25) {
        setCcEmailsError('Too many CC email addresses. Maximum allowed is 25.')
        setGenerating(false)
        return
      }

      setCcEmailsError('')

      const formData = buildFormDataFromCurrentInputs()
      console.log('[SignOff] Generating with formData:', formData)

      await axios.post('/api/signoff/generate', {
        projectId,
        userId: currentUserId,
        jiraStoryKey: fetchedStories.length > 1 ? fetchedStories.map(s => s.key).join(', ') : jiraData?.key,
        jiraStoryUrl: jiraUrl,
        formData,
        approverIds: selectedApprovers,
        resubmissionFromSignoffId: resubmitFrom || undefined,
        ccEmails: uniqueCcEmails,
      })

      sessionStorage.removeItem(wizardStorageKey)

      setStep('complete')
    } catch (error: unknown) {
      const errorMsg = (error as any)?.response?.data?.error || (error as Error).message || 'Unknown error'
      console.error('Failed to generate sign-off:', error, 'Message:', errorMsg)
      alert(`Failed to generate sign-off document: ${errorMsg}`)
    } finally {
      setGenerating(false)
    }
  }

  function buildTestingPhases(selected: string[] | undefined): Record<string, boolean> {
    const normalized = (selected || []).map(s => s.toLowerCase().trim())
    const has = (terms: string[]) => normalized.some(value => terms.some(term => value.includes(term)))
    const result: Record<string, boolean> = {
      system: has(['system']),
      integration: has(['integration']),
      security: has(['security']),
      functionality: has(['functionality']),
      regression: has(['regression']),
      ada: has(['ada']),
      interface: has(['interface']),
      uat: has(['user acceptance', 'uat']),
      performance: has(['performance']),
      production: has(['production validation', 'production']),
    }
    return result
  }

  function buildExitCriteria(jData: JiraData | null) {
    const hasDefects = jData?.linkedDefects && jData.linkedDefects.length > 0
    return [
      {
        component: 'No Priority-1 or Priority-2 defects outstanding from system integration testing',
        status: hasDefects ? 'Review required' : 'All Priority-1 and Priority-2 defects are resolved and closed',
        remarks: 'Yes',
      },
      {
        component: 'All medium and low issues accepted and signed-off',
        status: 'All medium and Low issues are resolved and closed',
        remarks: 'Yes',
      },
      {
        component: 'Test Phase Summary completed and signed off',
        status: 'Test Phase Summary completed',
        remarks: 'Yes',
      },
    ]
  }

  return (
    <div className="max-w-5xl mx-auto space-y-6 fade-in">
      {/* Header */}
      <section className="glass-card rounded-3xl p-6 lg:p-8 soft-grid">
        <button onClick={() => navigate('/')} className="inline-flex items-center gap-1.5 text-slate-600 hover:text-slate-900 mb-4 font-medium">
          <ArrowLeft className="w-4 h-4" /> Back to Dashboard
        </button>
        <h1 className="text-3xl lg:text-4xl font-bold text-slate-900">New Sign-Off Document</h1>
        <p className="text-slate-600 mt-2">Create a structured sign-off with Jira context, AI-guided details, and controlled approver routing.</p>
      </section>

      {/* Progress Steps */}
      <div className="surface-card rounded-2xl p-4 overflow-x-auto">
        <div className="flex items-center gap-2 min-w-max">
          {steps.map((s, idx) => (
            <div key={s.key} className="flex items-center">
              <div className={`flex items-center gap-2 px-3 py-2 rounded-full text-sm font-semibold ${
                step === s.key ? 'bg-cyan-700/10 text-cyan-700 border border-cyan-700/25' :
                steps.findIndex(st => st.key === step) > idx ? 'bg-emerald-100 text-emerald-700 border border-emerald-200' :
                'bg-slate-100 text-slate-500 border border-slate-200'
              }`}>
                {steps.findIndex(st => st.key === step) > idx ? (
                  <CheckCircle className="w-4 h-4" />
                ) : (
                  <span className="w-5 h-5 rounded-full bg-current/20 flex items-center justify-center text-xs">{idx + 1}</span>
                )}
                {s.label}
              </div>
              {idx < steps.length - 1 && <div className="w-8 h-px bg-slate-300 mx-1"></div>}
            </div>
          ))}
        </div>
      </div>

      {/* Step Content */}
      <div className="surface-card rounded-2xl p-6 lg:p-7 fade-in-delay">
        {/* Step 1: Jira Integration */}
        {step === 'jira' && (
          <div>
            <h2 className="text-xl font-semibold text-slate-900 mb-3">Connect to Jira</h2>
            <p className="text-slate-600 mb-6">Enter your Jira user story link or key to auto-fetch project details, defect data, and test evidence. You can enter multiple story keys separated by commas for a consolidated sign-off.</p>
            
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-semibold text-slate-700 mb-1">Jira Story Link or Key(s)</label>
                <input
                  type="text"
                  value={jiraUrl}
                  onChange={(e) => setJiraUrl(e.target.value)}
                  placeholder="e.g., WCDA-126 or WCDA-126, WCDA-127, WCDA-128"
                  className="w-full px-4 py-2.5 border border-slate-300 rounded-xl focus:ring-2 focus:ring-cyan-700/30 focus:border-cyan-700/50"
                />
              </div>

              {jiraError && (
                <div className="flex items-center gap-2 p-3 bg-amber-50 border border-amber-200 rounded-xl">
                  <AlertCircle className="w-5 h-5 text-amber-600" />
                  <p className="text-sm text-amber-700">{jiraError}</p>
                </div>
              )}

              <div className="flex gap-3">
                <button
                  onClick={fetchJiraData}
                  disabled={jiraLoading || !jiraUrl.trim()}
                  className="px-6 py-2.5 bg-cyan-700 text-white rounded-xl hover:bg-cyan-800 disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2 font-semibold"
                >
                  {jiraLoading && <Loader2 className="w-4 h-4 animate-spin" />}
                  Fetch from Jira
                </button>
              </div>
            </div>

            {jiraData && (
              <div className="mt-6 p-4 bg-emerald-50 border border-emerald-200 rounded-xl">
                <h3 className="font-medium text-green-800 mb-2">✓ Data fetched successfully {fetchedStories.length > 1 ? `(${fetchedStories.length} stories consolidated)` : ''}</h3>
                <dl className="grid grid-cols-2 gap-2 text-sm">
                  <dt className="text-slate-600">Project:</dt>
                  <dd className="font-medium">{jiraData.projectName}</dd>
                  <dt className="text-slate-600">Sprint:</dt>
                  <dd className="font-medium">{jiraData.sprintName}</dd>
                  <dt className="text-slate-600">{fetchedStories.length > 1 ? 'Stories:' : 'Story:'}</dt>
                  <dd className="font-medium">{fetchedStories.length > 1 ? fetchedStories.map(s => s.key).join(', ') : jiraData.summary}</dd>
                  <dt className="text-slate-600">Defects:</dt>
                  <dd className="font-medium">{jiraData.linkedDefects?.length || 0} found</dd>
                </dl>
              </div>
            )}
          </div>
        )}

        {/* Step 2: AI-Generated Questions */}
        {step === 'questions' && (
          <div className="space-y-6">
            <h2 className="text-xl font-semibold text-slate-900 mb-2">Complete Sign-Off Details</h2>
            <p className="text-slate-600 mb-6">
              AI has identified the following fields that need your input (other fields were auto-populated from Jira).
            </p>

            {questionSummary && (
              <section className="rounded-2xl border border-cyan-200 bg-cyan-50/60 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                  <div className="inline-flex items-center gap-2 text-cyan-900">
                    <Sparkles className="w-4 h-4" />
                    <h3 className="text-sm font-bold uppercase tracking-wide">AI Contribution</h3>
                  </div>
                  <span className="inline-flex items-center rounded-full px-3 py-1 text-xs font-semibold bg-cyan-700 text-white">
                    {questionSummary.aiCoveragePercent}% coverage
                  </span>
                </div>
                <div className="grid grid-cols-2 md:grid-cols-3 gap-3 text-sm">
                  <div className="rounded-xl border border-cyan-100 bg-white px-3 py-2">
                    <p className="text-slate-500">Expected fields</p>
                    <p className="font-semibold text-slate-900">{questionSummary.totalExpectedFields}</p>
                  </div>
                  <div className="rounded-xl border border-cyan-100 bg-white px-3 py-2">
                    <p className="text-slate-500">Auto-filled from Jira</p>
                    <p className="font-semibold text-slate-900">{questionSummary.autoFilledFromJira}</p>
                  </div>
                  <div className="rounded-xl border border-cyan-100 bg-white px-3 py-2">
                    <p className="text-slate-500">AI-generated questions</p>
                    <p className="font-semibold text-slate-900">{questionSummary.aiGeneratedQuestions}</p>
                  </div>
                  <div className="rounded-xl border border-cyan-100 bg-white px-3 py-2">
                    <p className="text-slate-500">Fallback questions</p>
                    <p className="font-semibold text-slate-900">{questionSummary.fallbackQuestions}</p>
                  </div>
                  <div className="rounded-xl border border-cyan-100 bg-white px-3 py-2">
                    <p className="text-slate-500">Deterministic questions</p>
                    <p className="font-semibold text-slate-900">{questionSummary.deterministicQuestions}</p>
                  </div>
                </div>
              </section>
            )}

            <div className="grid grid-cols-1 xl:grid-cols-[1.45fr,0.75fr] gap-6">
              <div className="space-y-5">
                {Object.entries(questionGroups).map(([category, groupedQuestions]) => {
                  const requiredInGroup = groupedQuestions.filter((q) => q.required).length
                  const completedInGroup = groupedQuestions.filter((q) => q.required && isAnswerFilled(getQuestionAnswer(q))).length

                  return (
                    <section key={category} className="rounded-2xl border border-slate-200 bg-white/80 p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                        <h3 className="text-sm font-bold uppercase tracking-wide text-slate-700">
                          {CATEGORY_LABELS[category] || category.replace(/_/g, ' ')}
                        </h3>
                        <span className="inline-flex items-center rounded-full px-2.5 py-1 text-xs font-semibold bg-cyan-700/10 text-cyan-700">
                          {completedInGroup}/{requiredInGroup || groupedQuestions.length} complete
                        </span>
                      </div>

                      <div className="space-y-4">
                        {groupedQuestions.map((q) => (
                          <div
                            key={q.id}
                            ref={(element) => {
                              questionElementRefs.current[q.id] = element
                            }}
                            className={`rounded-xl p-2 -m-2 transition-all duration-300 ${
                              highlightedQuestionId === q.id ? 'ring-2 ring-amber-300 bg-amber-50/60 animate-pulse' : ''
                            }`}
                          >
                            <label className="block text-sm font-semibold text-slate-700 mb-1.5">
                              <span className="inline-flex flex-wrap items-center gap-2">
                                <span>{q.question} {q.required && <span className="text-red-500">*</span>}</span>
                                <span
                                  className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                                    q.meta?.source === 'ai'
                                      ? 'bg-cyan-700/10 text-cyan-700'
                                      : q.meta?.source === 'fallback'
                                      ? 'bg-amber-100 text-amber-700'
                                      : 'bg-slate-100 text-slate-600'
                                  }`}
                                  title={q.meta?.reason || 'Question source unavailable'}
                                >
                                  {q.meta?.source === 'ai'
                                    ? 'AI-generated'
                                    : q.meta?.source === 'fallback'
                                    ? 'Rule fallback'
                                    : 'Rule-based'}
                                </span>
                              </span>
                            </label>

                            {/* Special handling for document_owner field */}
                            {q.fieldMapping === 'document_owner' && (
                              <div className="space-y-2">
                                <div className="flex items-center gap-3">
                                  <input
                                    type="checkbox"
                                    id="po-checkbox"
                                    checked={documentOwnerMode === 'same-as-po'}
                                    onChange={() => {
                                      setDocumentOwnerMode('same-as-po')
                                      handleAnswerChange(q.id, 'same-as-po')
                                    }}
                                    className="w-4 h-4 rounded border-slate-300 text-cyan-700 focus:ring-cyan-700/30"
                                  />
                                  <label htmlFor="po-checkbox" className="text-sm text-slate-700">Same as Product Owner</label>
                                </div>
                                <div className="flex items-center gap-3">
                                  <input
                                    type="checkbox"
                                    id="na-checkbox"
                                    checked={documentOwnerMode === 'na'}
                                    onChange={() => {
                                      setDocumentOwnerMode('na')
                                      handleAnswerChange(q.id, 'na')
                                    }}
                                    className="w-4 h-4 rounded border-slate-300 text-cyan-700 focus:ring-cyan-700/30"
                                  />
                                  <label htmlFor="na-checkbox" className="text-sm text-slate-700">N/A</label>
                                </div>
                              </div>
                            )}

                            {/* Special handling for project_prj_id field */}
                            {q.fieldMapping === 'project_prj_id' && (
                              <div className="space-y-2">
                                <div className="relative">
                                  <select
                                    value={selectedProjectId}
                                    onChange={(e) => {
                                      setSelectedProjectId(e.target.value)
                                      // Also update the answer for fallback behavior
                                      handleAnswerChange(q.id, e.target.value)
                                    }}
                                    className={`w-full px-4 py-2.5 border rounded-xl focus:ring-2 focus:ring-cyan-700/30 focus:border-cyan-700/50 ${
                                      missingRequiredFields.includes(q.id) || missingRequiredFields.includes(q.fieldMapping)
                                        ? 'border-red-300 bg-red-50/40'
                                        : 'border-slate-300'
                                    }`}
                                  >
                                    <option value="">Select a project...</option>
                                    {projectIds.map((proj) => (
                                      <option key={proj.id} value={proj.prj_id}>
                                        {proj.label}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              </div>
                            )}

                            {q.type === 'text' && q.fieldMapping !== 'document_owner' && q.fieldMapping !== 'project_prj_id' && (
                              <input
                                type="text"
                                value={(answers[q.id] as string) || ''}
                                onChange={(e) => handleAnswerChange(q.id, e.target.value)}
                                className={`w-full px-4 py-2.5 border rounded-xl focus:ring-2 focus:ring-cyan-700/30 focus:border-cyan-700/50 ${
                                  missingRequiredFields.includes(q.id) || missingRequiredFields.includes(q.fieldMapping)
                                    ? 'border-red-300 bg-red-50/40'
                                    : 'border-slate-300'
                                }`}
                              />
                            )}

                            {q.type === 'textarea' && (
                              <textarea
                                value={(answers[q.id] as string) || ''}
                                onChange={(e) => handleAnswerChange(q.id, e.target.value)}
                                rows={3}
                                className={`w-full px-4 py-2.5 border rounded-xl focus:ring-2 focus:ring-cyan-700/30 focus:border-cyan-700/50 ${
                                  missingRequiredFields.includes(q.id) || missingRequiredFields.includes(q.fieldMapping)
                                    ? 'border-red-300 bg-red-50/40'
                                    : 'border-slate-300'
                                }`}
                              />
                            )}

                            {q.type === 'select' && (
                              <select
                                value={(answers[q.id] as string) || ''}
                                onChange={(e) => handleAnswerChange(q.id, e.target.value)}
                                className={`w-full px-4 py-2.5 border rounded-xl focus:ring-2 focus:ring-cyan-700/30 focus:border-cyan-700/50 ${
                                  missingRequiredFields.includes(q.id) || missingRequiredFields.includes(q.fieldMapping)
                                    ? 'border-red-300 bg-red-50/40'
                                    : 'border-slate-300'
                                }`}
                              >
                                <option value="">Select...</option>
                                {q.options?.map((opt) => (
                                  <option key={opt} value={opt}>
                                    {q.fieldMapping === 'signoff_response'
                                      ? (SIGNOFF_RESPONSE_LABELS[opt] || opt)
                                      : opt}
                                  </option>
                                ))}
                              </select>
                            )}

                            {q.type === 'multiselect' && (
                              <div className="flex flex-wrap gap-2">
                                {q.options?.map((opt) => {
                                  const current = getQuestionAnswerAsArray(q)
                                  const selected = current.includes(opt)
                                  return (
                                    <button
                                      key={opt}
                                      type="button"
                                      onClick={() => {
                                        const updated = selected
                                          ? current.filter(v => v !== opt)
                                          : [...current, opt]
                                        handleAnswerChange(q.id, updated)
                                      }}
                                      className={`px-3 py-1.5 rounded-lg text-sm border transition-colors ${
                                        selected
                                          ? 'bg-cyan-700/10 border-cyan-700/35 text-cyan-700'
                                          : 'bg-white border-slate-300 text-slate-600 hover:bg-slate-50'
                                      }`}
                                    >
                                      {opt}
                                    </button>
                                  )
                                })}
                              </div>
                            )}

                            {(missingRequiredFields.includes(q.id) || missingRequiredFields.includes(q.fieldMapping)) && (
                              <p className="mt-1 text-sm text-red-600">This field is required.</p>
                            )}
                          </div>
                        ))}
                      </div>
                    </section>
                  )
                })}
              </div>

              <aside className="xl:sticky xl:top-6 h-fit space-y-4">
                <div className="rounded-2xl border border-slate-200 bg-white p-4">
                  <div className="flex items-center gap-2 mb-3 text-slate-800">
                    <ListChecks className="w-4 h-4 text-cyan-700" />
                    <h3 className="font-semibold">Completion Status</h3>
                  </div>
                  <p className="text-sm text-slate-600 mb-2">Required fields completed</p>
                  <div className="w-full bg-slate-100 rounded-full h-2.5 mb-2">
                    <div className="bg-cyan-700 h-2.5 rounded-full transition-all" style={{ width: `${completionPercent}%` }}></div>
                  </div>
                  <p className="text-sm font-semibold text-slate-800">{completedRequiredCount}/{requiredQuestionCount} ({completionPercent}%)</p>
                </div>

                <div className="rounded-2xl border border-slate-200 bg-white p-4">
                  <div className="flex items-center gap-2 mb-3 text-slate-800">
                    <Sparkles className="w-4 h-4 text-amber-600" />
                    <h3 className="font-semibold">AI Guidance</h3>
                  </div>
                  <p className="text-sm text-slate-600">Answer required fields first. Keep narrative fields concise to reduce DOCX layout expansion.</p>
                </div>

                <div className="rounded-2xl border border-slate-200 bg-white p-4">
                  <div className="flex items-center gap-2 mb-3 text-slate-800">
                    <ShieldCheck className="w-4 h-4 text-emerald-600" />
                    <h3 className="font-semibold">Quality Gate</h3>
                  </div>
                  <p className="text-sm text-slate-600">You cannot move forward until all required inputs are complete and validated.</p>
                </div>
              </aside>
            </div>

            {questionStepError && (
              <div className="mt-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                {questionStepError}
              </div>
            )}

            <div className="flex justify-between mt-6">
              <button
                onClick={() => setStep('jira')}
                className="px-6 py-2.5 border border-slate-300 text-slate-700 rounded-xl hover:bg-slate-50 font-medium"
              >
                Back
              </button>
              <button
                onClick={handleQuestionsNext}
                className="px-6 py-2.5 bg-cyan-700 text-white rounded-xl hover:bg-cyan-800 flex items-center gap-2 font-semibold"
              >
                Next: {isResubmissionFlow && selectedApprovers.length > 0 ? 'Review' : 'Select Approvers'} <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {/* Step 3: Select Approvers */}
        {step === 'approvers' && (
          <div>
            <h2 className="text-xl font-semibold text-slate-900 mb-2">Select Approvers</h2>
            <p className="text-slate-600 mb-6">Choose who should approve this sign-off document. Suggested approvers are based on project configuration.</p>
            
            <ApproverSelector
              projectId={projectId!}
              selectedApprovers={selectedApprovers}
              onSelectionChange={setSelectedApprovers}
            />

            <div className="flex justify-between mt-6">
              <button onClick={() => setStep('questions')} className="px-6 py-2.5 border border-slate-300 text-slate-700 rounded-xl hover:bg-slate-50 font-medium">
                Back
              </button>
              <button
                onClick={() => setStep('review')}
                disabled={selectedApprovers.length === 0}
                className="px-6 py-2.5 bg-cyan-700 text-white rounded-xl hover:bg-cyan-800 disabled:opacity-50 flex items-center gap-2 font-semibold"
              >
                Next: Review <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {/* Step 4: Review & Generate */}
        {step === 'review' && (
          <div>
            <h2 className="text-xl font-semibold text-slate-900 mb-2">Review & Generate</h2>
            <p className="text-slate-600 mb-6">Review what will be submitted to the final document. Use Edit to make changes before generation.</p>

            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 mb-4">
              <section className="p-4 bg-slate-50 rounded-xl border border-slate-200">
                <div className="flex items-center justify-between gap-3 mb-3">
                  <h3 className="font-semibold text-slate-800">Jira Context</h3>
                  <button
                    type="button"
                    onClick={() => setStep('jira')}
                    className="text-xs font-semibold px-3 py-1.5 rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-100"
                  >
                    Edit Jira
                  </button>
                </div>
                <dl className="space-y-2 text-sm">
                  <div className="flex justify-between gap-3">
                    <dt className="text-slate-500">Project</dt>
                    <dd className="text-slate-800 font-medium text-right">{toDisplayValue(jiraData?.projectName)}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-slate-500">Story Keys</dt>
                    <dd className="text-slate-800 font-medium text-right">{toDisplayValue(fetchedStories.length > 0 ? fetchedStories.map(s => s.key) : jiraData?.key)}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-slate-500">Sprint</dt>
                    <dd className="text-slate-800 font-medium text-right">{toDisplayValue(jiraData?.sprintName)}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-slate-500">Story Owner</dt>
                    <dd className="text-slate-800 font-medium text-right">{toDisplayValue(jiraData?.assignee)}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-slate-500">Linked Defects</dt>
                    <dd className="text-slate-800 font-medium text-right">{toDisplayValue(jiraData?.linkedDefects?.length || 0)}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-slate-500">Evidence Files</dt>
                    <dd className="text-slate-800 font-medium text-right">{toDisplayValue(jiraData?.attachments?.length || 0)}</dd>
                  </div>
                </dl>
              </section>

              <section className="p-4 bg-slate-50 rounded-xl border border-slate-200">
                <div className="flex items-center justify-between gap-3 mb-3">
                  <h3 className="font-semibold text-slate-800">Document Preview</h3>
                  <button
                    type="button"
                    onClick={() => setStep('questions')}
                    className="text-xs font-semibold px-3 py-1.5 rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-100"
                  >
                    Edit Answers
                  </button>
                </div>
                <dl className="space-y-2 text-sm">
                  <div className="flex justify-between gap-3">
                    <dt className="text-slate-500">Project Title</dt>
                    <dd className="text-slate-800 font-medium text-right">{toDisplayValue(reviewFormData.projectTitle)}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-slate-500">PRJ ID</dt>
                    <dd className="text-slate-800 font-medium text-right">{toDisplayValue(reviewFormData.projectPrjId)}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-slate-500">Applications</dt>
                    <dd className="text-slate-800 font-medium text-right">{toDisplayValue(reviewFormData.applicationsUnderTest)}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-slate-500">Sign-Off Decision</dt>
                    <dd className="text-slate-800 font-medium text-right">{toDisplayValue(reviewFormData.signoffResponse)}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-slate-500">Outstanding Issues</dt>
                    <dd className="text-slate-800 font-medium text-right">{toDisplayValue(reviewFormData.outstandingIssues)}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-slate-500">Prepared By</dt>
                    <dd className="text-slate-800 font-medium text-right">{toDisplayValue(reviewFormData.preparedBy)}</dd>
                  </div>
                </dl>
              </section>
            </div>

            <section className="p-4 bg-slate-50 rounded-xl border border-slate-200 mb-4">
              <h3 className="font-semibold text-slate-800 mb-3">Testing & Quality Summary</h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                <div>
                  <p className="text-slate-500 mb-2">Enabled Testing Phases</p>
                  <div className="flex flex-wrap gap-2">
                    {enabledTestingPhases.length > 0 ? enabledTestingPhases.map((phase) => (
                      <span key={phase} className="px-2.5 py-1 rounded-full bg-cyan-100 text-cyan-800 text-xs font-semibold">
                        {phase.replace(/_/g, ' ')}
                      </span>
                    )) : (
                      <span className="text-slate-600">No testing phases selected</span>
                    )}
                  </div>
                </div>
                <div className="space-y-2">
                  <div className="flex justify-between gap-3">
                    <span className="text-slate-500">Defect Summary</span>
                    <span className="text-slate-800 font-medium text-right">{toDisplayValue(reviewFormData.defectSummary)}</span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-slate-500">In Scope</span>
                    <span className="text-slate-800 font-medium text-right">{toDisplayValue(reviewFormData.inScopeItems)}</span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-slate-500">Out of Scope</span>
                    <span className="text-slate-800 font-medium text-right">{toDisplayValue(reviewFormData.outOfScopeItems)}</span>
                  </div>
                </div>
              </div>
            </section>

            <section className="p-4 bg-slate-50 rounded-xl border border-slate-200 mb-6">
              <div className="flex items-center justify-between gap-3 mb-3">
                <h3 className="font-semibold text-slate-700">Approvers ({selectedApprovers.length})</h3>
                {!isResubmissionFlow && (
                  <button
                    type="button"
                    onClick={() => setStep('approvers')}
                    className="text-xs font-semibold px-3 py-1.5 rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-100"
                  >
                    Edit Approvers
                  </button>
                )}
              </div>
              {isResubmissionFlow && !resubmissionContextLoaded && (
                <p className="text-sm text-slate-500 mb-2">Loading previous approver chain...</p>
              )}
              {isResubmissionFlow && resubmissionContextLoaded && selectedApprovers.length > 0 && (
                <p className="text-sm text-cyan-700 mb-2">Approvers are reused automatically from the rejected sign-off email chain.</p>
              )}
              <div className="flex flex-wrap gap-2">
                {selectedApprovers.map(a => (
                  <span key={a.id} className="px-2.5 py-1 brand-chip rounded-full text-sm font-medium">
                    {a.name} ({a.position})
                  </span>
                ))}
              </div>
            </section>

            <section className="p-4 bg-slate-50 rounded-xl border border-slate-200 mb-6">
              <h3 className="font-semibold text-slate-700 mb-2">CC Recipients For This Sign-Off Mail Chain</h3>
              <p className="text-sm text-slate-600 mb-3">
                These addresses will be CC'd consistently for this specific sign-off thread (requests, reminders, escalations, approvals, rejections, and resubmissions).
              </p>
              <textarea
                value={ccEmailsInput}
                onChange={(e) => {
                  setCcEmailsInput(e.target.value)
                  if (ccEmailsError) {
                    setCcEmailsError('')
                  }
                }}
                rows={3}
                placeholder="stakeholder1@adusa.com, stakeholder2@adusa.com"
                className={`w-full px-4 py-2.5 border rounded-xl focus:ring-2 focus:ring-cyan-700/30 focus:border-cyan-700/50 ${
                  ccEmailsError ? 'border-red-300 bg-red-50/40' : 'border-slate-300'
                }`}
              />
              <p className="mt-2 text-xs text-slate-500">Separate with commas, semicolons, or new lines. Maximum 25 emails.</p>
              {ccEmailsError && <p className="mt-2 text-sm text-red-600">{ccEmailsError}</p>}
            </section>

            <div className="flex justify-between">
              <button onClick={() => setStep(isResubmissionFlow ? 'questions' : 'approvers')} className="px-6 py-2.5 border border-slate-300 text-slate-700 rounded-xl hover:bg-slate-50 font-medium">
                Back
              </button>
              <button
                onClick={handleGenerate}
                disabled={generating || selectedApprovers.length === 0}
                className="px-6 py-2.5 bg-emerald-600 text-white rounded-xl hover:bg-emerald-700 disabled:opacity-50 flex items-center gap-2 font-semibold"
              >
                {generating ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle className="w-4 h-4" />}
                Generate & Send to Approvers
              </button>
            </div>
          </div>
        )}

        {/* Step 5: Complete */}
        {step === 'complete' && (
          <div className="text-center py-8">
            <CheckCircle className="w-16 h-16 text-green-500 mx-auto mb-4" />
            <h2 className="text-2xl font-bold text-slate-900 mb-2">Sign-Off Document Generated!</h2>
            <p className="text-slate-500 mb-6">
              The document has been created and sent to {selectedApprovers.length} approver(s) for review.
              Automated reminders will be sent if approval is pending for more than 24 hours.
            </p>
            <div className="flex justify-center gap-4">
              <button onClick={() => navigate('/')} className="px-6 py-2.5 border border-slate-300 text-slate-700 rounded-xl hover:bg-slate-50 font-medium">
                Back to Dashboard
              </button>
              <button onClick={() => navigate('/tracker')} className="px-6 py-2.5 bg-cyan-700 text-white rounded-xl hover:bg-cyan-800 font-semibold">
                View Approval Tracker
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
