import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import Dashboard from '../pages/Dashboard';

const navigateMock = vi.fn();

vi.mock('axios');
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return {
    ...actual,
    useNavigate: () => navigateMock,
  };
});

const mockedAxios = axios as unknown as {
  get: ReturnType<typeof vi.fn>;
};

describe('Dashboard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('loads and displays projects from API', async () => {
    mockedAxios.get.mockResolvedValueOnce({
      data: [
        { id: '1', name: 'Data Project', prj_id: 'PRJ01846', total_signoffs: 3, pending_approvals: 1 },
        { id: '2', name: 'Corp Project', prj_id: 'PRJ00291', total_signoffs: 1, pending_approvals: 0 },
      ],
    });

    render(<Dashboard />);

    expect(document.querySelector('.animate-spin')).toBeTruthy();

    await waitFor(() => {
      expect(screen.getByText('Data Project')).toBeInTheDocument();
      expect(screen.getByText('Corp Project')).toBeInTheDocument();
    });
  });

  it('filters projects by selected OBS', async () => {
    mockedAxios.get.mockResolvedValueOnce({
      data: [
        { id: '1', name: 'Data Project', prj_id: 'PRJ01846', total_signoffs: 3, pending_approvals: 1 },
        { id: '2', name: 'Corp Project', prj_id: 'PRJ00291', total_signoffs: 1, pending_approvals: 0 },
      ],
    });

    render(<Dashboard />);

    await waitFor(() => expect(screen.getByText('Data Project')).toBeInTheDocument());

    await userEvent.selectOptions(screen.getByRole('combobox'), 'Corporate Technology');

    expect(screen.getByText('Corp Project')).toBeInTheDocument();
    expect(screen.queryByText('Data Project')).not.toBeInTheDocument();
  });

  it('navigates to signoff flow when card is clicked', async () => {
    mockedAxios.get.mockResolvedValueOnce({
      data: [{ id: '1', name: 'Data Project', prj_id: 'PRJ01846', total_signoffs: 3, pending_approvals: 1 }],
    });

    render(<Dashboard />);
    await waitFor(() => expect(screen.getByText('Data Project')).toBeInTheDocument());

    await userEvent.click(screen.getByText('Data Project'));

    expect(navigateMock).toHaveBeenCalledWith('/signoff/new/1');
  });
});
