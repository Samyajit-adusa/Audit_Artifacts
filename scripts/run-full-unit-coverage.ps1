$ErrorActionPreference = 'Stop'

Write-Host '[1/2] Running backend unit tests with coverage...' -ForegroundColor Cyan
Push-Location "$PSScriptRoot\..\backend"
npm run test:coverage
Pop-Location

Write-Host '[2/2] Running frontend unit tests with coverage...' -ForegroundColor Cyan
Push-Location "$PSScriptRoot\..\frontend"
npm run test:coverage
Pop-Location

Write-Host 'Unit coverage run completed.' -ForegroundColor Green
Write-Host 'Backend report: backend/coverage/lcov-report/index.html'
Write-Host 'Frontend report: frontend/coverage/index.html'
