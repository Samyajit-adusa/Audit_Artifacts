import { FormEvent, useEffect, useState } from 'react'
import axios from 'axios'
import DOMPurify from 'dompurify'
import { Save, User, Mail } from 'lucide-react'

interface UserData {
  id: string
  name: string
  email: string
  email_signature?: string
  department?: string
  role?: string
}

export default function UserProfile() {
  const [user, setUser] = useState<UserData | null>(null)
  const [loading, setLoading] = useState<boolean>(true)
  const [saving, setSaving] = useState<boolean>(false)
  const [error, setError] = useState<string>('')
  const [success, setSuccess] = useState<string>('')

  const [name, setName] = useState<string>('')
  const [email, setEmail] = useState<string>('')
  const [signature, setSignature] = useState<string>('')
  const [department, setDepartment] = useState<string>('')

  useEffect(() => {
    loadProfile()
  }, [])

  async function loadProfile(): Promise<void> {
    try {
      setLoading(true)
      setError('')
      const response = await axios.get('/api/users/me')
      const userData = response.data as UserData
      setUser(userData)
      setName(userData.name)
      setEmail(userData.email)
      setSignature(userData.email_signature || '')
      setDepartment(userData.department || '')
    } catch (err) {
      console.error('Failed to load profile:', err)
      setError('Failed to load your profile')
    } finally {
      setLoading(false)
    }
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault()
    try {
      setSaving(true)
      setError('')
      setSuccess('')

      await axios.put('/api/users/me', {
        name,
        email,
        email_signature: signature,
        department,
      })

      setSuccess('Profile updated successfully!')
      setTimeout(() => setSuccess(''), 3000)
    } catch (err) {
      console.error('Failed to update profile:', err)
      const message = (err as { response?: { data?: { error?: string } } })?.response?.data?.error || 'Failed to update profile'
      setError(message)
    } finally {
      setSaving(false)
    }
  }

  if (loading) {
    return (
      <div className="flex justify-center items-center min-h-screen">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mb-4"></div>
          <p className="text-gray-600">Loading your profile...</p>
        </div>
      </div>
    )
  }

  return (
    <div className="max-w-2xl mx-auto p-6">
      <div className="bg-white rounded-lg shadow">
        <div className="border-b border-gray-200 px-6 py-4 flex items-center gap-3">
          <User className="w-6 h-6 text-blue-600" />
          <h1 className="text-2xl font-bold text-gray-900">User Profile</h1>
        </div>

        {error && (
          <div className="m-4 p-4 bg-red-50 border border-red-200 text-red-700 rounded-lg">
            {error}
          </div>
        )}

        {success && (
          <div className="m-4 p-4 bg-green-50 border border-green-200 text-green-700 rounded-lg">
            {success}
          </div>
        )}

        <form onSubmit={handleSubmit} className="p-6 space-y-6">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">
              Full Name
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              placeholder="Your full name"
              required
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2 flex items-center gap-2">
              <Mail className="w-4 h-4" />
              Email Address
            </label>
            <input
              type="email"
              value={email}
              disabled
              className="w-full px-4 py-2 border border-gray-300 rounded-lg bg-gray-50 text-gray-600 cursor-not-allowed"
            />
            <p className="text-xs text-gray-500 mt-1">Email address cannot be changed</p>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">
              Department
            </label>
            <input
              type="text"
              value={department}
              onChange={(e) => setDepartment(e.target.value)}
              className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              placeholder="Your department"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">
              Email Signature
            </label>
            <p className="text-xs text-gray-600 mb-2">
              This signature will be added to approval request emails and resubmission emails.
              You can use HTML formatting if needed (e.g., &lt;br&gt;, &lt;strong&gt;, &lt;em&gt;).
            </p>
            <textarea
              value={signature}
              onChange={(e) => setSignature(e.target.value)}
              rows={6}
              className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent font-mono text-sm"
              placeholder="Your email signature&#10;&#10;Example:&#10;Best regards,&#10;[Your Name]&#10;QA Engineer&#10;[Company Name]"
            />
          </div>

          <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
            <h3 className="font-semibold text-blue-900 mb-2">Signature Preview</h3>
            <div
              className="bg-white border border-blue-200 rounded p-3 text-sm text-gray-700 whitespace-pre-wrap"
              // S5: sanitize user-supplied HTML to prevent stored XSS
              dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(signature || '(Your signature will appear here)') }}
            />
          </div>

          <button
            type="submit"
            disabled={saving}
            className="w-full flex items-center justify-center gap-2 px-6 py-3 bg-blue-600 text-white rounded-lg font-semibold hover:bg-blue-700 disabled:bg-gray-400 cursor-pointer transition"
          >
            <Save className="w-5 h-5" />
            {saving ? 'Saving...' : 'Save Profile'}
          </button>
        </form>
      </div>
    </div>
  )
}
