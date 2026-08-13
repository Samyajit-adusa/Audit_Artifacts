import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { MemoryRouter } from 'react-router-dom';
import Layout from '../components/Layout';

vi.mock('axios');

const mockedAxios = axios as unknown as {
  get: ReturnType<typeof vi.fn>;
  put: ReturnType<typeof vi.fn>;
  isAxiosError: (err: unknown) => boolean;
};

describe('Layout', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mockedAxios.isAxiosError = () => false;
  });

  it('loads current user and renders children', async () => {
    mockedAxios.get.mockResolvedValueOnce({
      data: { name: 'QA User', email: 'qa@example.com', role: 'qa_engineer' },
    });

    render(
      <MemoryRouter initialEntries={['/']}>
        <Layout>
          <div>Child Content</div>
        </Layout>
      </MemoryRouter>
    );

    expect(screen.getByText('Child Content')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getAllByText(/qa@example.com/i).length).toBeGreaterThan(0);
    });
  });

  it('opens signature modal and saves signature', async () => {
    mockedAxios.get
      .mockResolvedValueOnce({ data: { name: 'QA User', email: 'qa@example.com', role: 'qa_engineer' } })
      .mockResolvedValueOnce({ data: { signature: 'Best regards' } });
    mockedAxios.put.mockResolvedValueOnce({ data: {} });

    render(
      <MemoryRouter initialEntries={['/']}>
        <Layout>
          <div>Child Content</div>
        </Layout>
      </MemoryRouter>
    );

    await waitFor(() => expect(screen.getAllByText(/Edit Signature/i).length).toBeGreaterThan(0));

    await userEvent.click(screen.getAllByText(/Edit Signature/i)[0]);

    await waitFor(() => {
      expect(screen.getByText('Email Signature')).toBeInTheDocument();
      expect(screen.getByDisplayValue('Best regards')).toBeInTheDocument();
    });

    await userEvent.type(screen.getByRole('textbox'), '\nUpdated');
    await userEvent.click(screen.getByRole('button', { name: /Save Signature/i }));

    await waitFor(() => {
      expect(screen.getByText(/Signature saved successfully/i)).toBeInTheDocument();
    });

    expect(mockedAxios.put).toHaveBeenCalledWith('/api/users/me/signature', {
      signature: 'Best regards\nUpdated',
    });
  });
});
