/**
 * Live credential checks for Jira, SharePoint (Microsoft Graph) and Azure OpenAI.
 *
 * These call real services using values from the repository root .env, so they are
 * excluded from `npm test` and only run via `npm run test:credentials`.
 * Failures report HTTP status / error codes only — never secrets, tokens or response bodies.
 */
import path from 'path';
import dotenv from 'dotenv';
import axios from 'axios';
import { AzureOpenAI } from 'openai';

dotenv.config({ path: path.resolve(__dirname, '..', '..', '..', '..', '.env') });

const TIMEOUT_MS = 30000;

function env(name: string): string {
  return String(process.env[name] || '').trim();
}

function requireEnv(names: string[]): void {
  const missing = names.filter((name) => !env(name));
  if (missing.length) {
    throw new Error(`Missing required .env values: ${missing.join(', ')}`);
  }
}

function describeError(error: unknown): string {
  const err = error as {
    response?: { status?: number; data?: { error?: unknown; error_codes?: unknown } };
    status?: number;
    code?: string;
  };
  const status = err?.response?.status ?? err?.status;
  if (status) {
    // Azure AD returns non-secret diagnostic codes (e.g. AADSTS7000215 = invalid client secret).
    const data = err?.response?.data;
    const aadError = typeof data?.error === 'string' && /^[a-z_]+$/.test(data.error) ? data.error : '';
    const aadCodes = Array.isArray(data?.error_codes)
      ? data.error_codes.filter((c): c is number => Number.isInteger(c)).map((c) => `AADSTS${c}`)
      : [];
    const detail = [aadError, ...aadCodes].filter(Boolean).join(' ');
    return detail ? `HTTP ${status} (${detail})` : `HTTP ${status}`;
  }
  const code = typeof err?.code === 'string' && /^[A-Z0-9_]+$/.test(err.code) ? err.code : 'REQUEST_FAILED';
  return code;
}

// Re-throws with a sanitized message so Jest never prints headers, tokens or request config.
async function sanitized<T>(label: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    throw new Error(`${label} failed: ${describeError(error)}`);
  }
}

describe('Live credentials: Jira', () => {
  it('authenticates with JIRA_EMAIL / JIRA_API_TOKEN', async () => {
    requireEnv(['JIRA_BASE_URL', 'JIRA_EMAIL', 'JIRA_API_TOKEN']);
    const baseUrl = env('JIRA_BASE_URL').replace(/\/+$/, '');
    const auth = Buffer.from(`${env('JIRA_EMAIL')}:${env('JIRA_API_TOKEN')}`).toString('base64');

    const status = await sanitized('Jira /myself', async () => {
      const response = await fetch(`${baseUrl}/rest/api/3/myself`, {
        headers: { Authorization: `Basic ${auth}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) {
        throw Object.assign(new Error('Jira request failed'), { status: response.status });
      }
      const body = (await response.json()) as { accountId?: string; active?: boolean };
      return { hasAccountId: Boolean(body.accountId), active: body.active !== false };
    });

    expect(status.hasAccountId).toBe(true);
    expect(status.active).toBe(true);
  }, TIMEOUT_MS + 5000);
});

describe('Live credentials: SharePoint (Microsoft Graph)', () => {
  let accessToken = '';

  it('obtains an app token with SHAREPOINT_TENANT_ID / CLIENT_ID / CLIENT_SECRET', async () => {
    requireEnv(['SHAREPOINT_TENANT_ID', 'SHAREPOINT_CLIENT_ID', 'SHAREPOINT_CLIENT_SECRET']);
    const body = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: env('SHAREPOINT_CLIENT_ID'),
      client_secret: env('SHAREPOINT_CLIENT_SECRET'),
      scope: 'https://graph.microsoft.com/.default',
    });

    accessToken = await sanitized('SharePoint token request', async () => {
      const response = await axios.post<{ access_token?: string }>(
        `https://login.microsoftonline.com/${encodeURIComponent(env('SHAREPOINT_TENANT_ID'))}/oauth2/v2.0/token`,
        body,
        { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: TIMEOUT_MS }
      );
      return String(response.data?.access_token || '');
    });

    expect(accessToken.length).toBeGreaterThan(0);
  }, TIMEOUT_MS + 5000);

  it('can read the configured SharePoint site and its document libraries', async () => {
    if (!accessToken) {
      throw new Error('No SharePoint token available (see the token test failure)');
    }
    const siteName = env('SHAREPOINT_SITE_NAME') || 'RBSQA';
    const headers = { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' };

    const siteId = await sanitized('SharePoint site lookup', async () => {
      const response = await axios.get<{ id?: string }>(
        `https://graph.microsoft.com/v1.0/sites/aholddelhaize.sharepoint.com:/sites/${encodeURIComponent(siteName)}`,
        { headers, timeout: TIMEOUT_MS }
      );
      return String(response.data?.id || '');
    });
    expect(siteId.length).toBeGreaterThan(0);

    const driveCount = await sanitized('SharePoint drive listing', async () => {
      const response = await axios.get<{ value?: unknown[] }>(
        `https://graph.microsoft.com/v1.0/sites/${siteId}/drives`,
        { headers, timeout: TIMEOUT_MS }
      );
      return Array.isArray(response.data?.value) ? response.data.value.length : 0;
    });
    expect(driveCount).toBeGreaterThan(0);
  }, TIMEOUT_MS * 2 + 5000);
});

describe('Live credentials: Azure OpenAI', () => {
  it('gets a completion from the configured deployment with AZURE_OPENAI_API_KEY', async () => {
    requireEnv(['AZURE_OPENAI_API_KEY', 'AZURE_OPENAI_ENDPOINT']);
    const deployment = env('AZURE_DEPLOYMENT_NAME') || 'gpt-4o';

    const proxy = env('AI_HTTPS_PROXY') || env('HTTPS_PROXY') || env('HTTP_PROXY');
    let httpAgent: unknown;
    if (proxy) {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { HttpsProxyAgent } = require('https-proxy-agent');
      httpAgent = new HttpsProxyAgent(/^https?:\/\//i.test(proxy) ? proxy : `http://${proxy}`);
    }

    const client = new AzureOpenAI({
      apiKey: env('AZURE_OPENAI_API_KEY'),
      endpoint: env('AZURE_OPENAI_ENDPOINT'),
      apiVersion: env('OPENAI_API_VERSION') || '2024-06-01',
      deployment,
      timeout: TIMEOUT_MS,
      maxRetries: 0,
      ...(httpAgent ? { httpAgent: httpAgent as never } : {}),
    });

    const reply = await sanitized('Azure OpenAI completion', async () => {
      const result = await client.chat.completions.create({
        model: deployment,
        messages: [{ role: 'user', content: 'Reply with OK only.' }],
        max_tokens: 8,
        temperature: 0,
      });
      return String(result.choices?.[0]?.message?.content || '').trim();
    });

    expect(reply.length).toBeGreaterThan(0);
  }, TIMEOUT_MS + 5000);
});
