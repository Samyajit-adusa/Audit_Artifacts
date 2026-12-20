# QA Sign-Off Document Generator

## Local reports

Keep downloaded security reports and generated Word reports in `reports/`, not in Git.
To generate fresh coverage and the Word summary after installing the project dependencies,
run these commands from the repository root:

```sh
npm --prefix backend run test:coverage
npm --prefix frontend run test:coverage
node scripts/generate-unit-test-report-docx.js
```

The coverage tools write to `backend/coverage/` and `frontend/coverage/`.
`node scripts/generate-ai-usage-docx.js` writes its Word report to `reports/`.
SIT proof reports stay in `uploads/sit-proof/reports/` for the application's download feature.
All of these output directories are ignored by Git.

## Live credential checks

To confirm that the Jira, SharePoint, and Azure OpenAI credentials in the root `.env` are still valid, run:

```sh
npm --prefix backend run test:credentials
```

These tests call the real services, so they are excluded from `npm test`.
Failures show only HTTP status and Azure AD error codes, never secrets or tokens.
