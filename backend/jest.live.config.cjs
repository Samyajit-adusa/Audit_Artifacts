// Live credential checks against real Jira, SharePoint and Azure OpenAI services.
// Run with `npm run test:credentials`; excluded from the default unit test run.
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  testMatch: ['**/__tests__/live/**/*.live.test.ts'],
  clearMocks: true,
};
