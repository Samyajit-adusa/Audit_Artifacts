import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../App';

vi.mock('../components/Layout', () => ({
  default: ({ children }: { children: React.ReactNode }) => <div data-testid="layout">{children}</div>,
}));

vi.mock('../pages/Dashboard', () => ({ default: () => <div>Dashboard Page</div> }));
vi.mock('../pages/ExecutiveDashboard', () => ({ default: () => <div>Executive Dashboard Page</div> }));
vi.mock('../pages/SignOffWizard', () => ({ default: () => <div>SignOff Wizard Page</div> }));
vi.mock('../pages/ApprovalTracker', () => ({ default: () => <div>Approval Tracker Page</div> }));
vi.mock('../pages/SubmissionsPage', () => ({ default: () => <div>Submissions Page</div> }));
vi.mock('../pages/SitProofGenerator', () => ({ default: () => <div>SIT Proof Page</div> }));
vi.mock('../pages/UserProfile', () => ({ default: () => <div>User Profile Page</div> }));
vi.mock('../pages/UserManagement', () => ({ default: () => <div>User Management Page</div> }));
vi.mock('../pages/ApprovalPage', () => ({ default: () => <div>Approval Page</div> }));

describe('App routing', () => {
  beforeEach(() => {
    window.history.pushState({}, 'Test page', '/');
  });

  it('renders dashboard route by default', () => {
    render(<App />);
    expect(screen.getByText('Dashboard Page')).toBeInTheDocument();
    expect(screen.getByTestId('layout')).toBeInTheDocument();
  });

  it('renders submissions route', () => {
    window.history.pushState({}, 'Submissions', '/submissions');
    render(<App />);
    expect(screen.getByText('Submissions Page')).toBeInTheDocument();
  });

  it('renders approval details route', () => {
    window.history.pushState({}, 'Approval', '/approvals/123');
    render(<App />);
    expect(screen.getByText('Approval Page')).toBeInTheDocument();
  });
});
