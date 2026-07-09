import { BrowserRouter as Router, Routes, Route } from 'react-router-dom'
import Dashboard from './pages/Dashboard'
import SignOffWizard from './pages/SignOffWizard'
import ApprovalTracker from './pages/ApprovalTracker'
import ApprovalPage from './pages/ApprovalPage'
import SubmissionsPage from './pages/SubmissionsPage'
import ExecutiveDashboard from './pages/ExecutiveDashboard'
import UserManagement from './pages/UserManagement'
import UserProfile from './pages/UserProfile'
import SitProofGenerator from './pages/SitProofGenerator'
import Layout from './components/Layout'

function App() {
  return (
    <Router>
      <Layout>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/executive" element={<ExecutiveDashboard />} />
          <Route path="/signoff/new/:projectId" element={<SignOffWizard />} />
          <Route path="/tracker" element={<ApprovalTracker />} />
          <Route path="/submissions" element={<SubmissionsPage />} />
          <Route path="/sit-proof" element={<SitProofGenerator />} />
          <Route path="/profile" element={<UserProfile />} />
          <Route path="/users" element={<UserManagement />} />
          <Route path="/approvals/:signoffId" element={<ApprovalPage />} />
        </Routes>
      </Layout>
    </Router>
  )
}

export default App
