import React from 'react'
import ReactDOM from 'react-dom/client'
import axios from 'axios'
import App from './App'
import './index.css'

// Propagate switched user context to backend authorization checks.
axios.interceptors.request.use((config) => {
  const switchedUserId = window.localStorage.getItem('switchedUserId')
  if (switchedUserId) {
    const headers = (config.headers || {}) as Record<string, string>
    headers['x-user-id'] = switchedUserId
    config.headers = headers
  }
  return config
})

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
