import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import ApproverSelector from '../components/ApproverSelector';

vi.mock('axios');

const mockedAxios = axios as unknown as {
  get: ReturnType<typeof vi.fn>;
};

describe('ApproverSelector', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('auto-loads suggested approvers and calls selection change when empty', async () => {
    const onSelectionChange = vi.fn();

    mockedAxios.get
      .mockResolvedValueOnce({
        data: [{ id: 'a1', name: 'Alice', email: 'alice@example.com', position: 'Approver' }],
      })
      .mockResolvedValueOnce({
        data: [{ id: 'a2', name: 'Bob', email: 'bob@example.com', role: 'admin' }],
      });

    render(
      <ApproverSelector
        projectId="p1"
        selectedApprovers={[]}
        onSelectionChange={onSelectionChange}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('Alice')).toBeInTheDocument();
    });

    expect(onSelectionChange).toHaveBeenCalledWith([
      { id: 'a1', name: 'Alice', email: 'alice@example.com', position: 'Approver' },
    ]);
  });

  it('adds directory approver with selected position', async () => {
    const onSelectionChange = vi.fn();

    mockedAxios.get
      .mockResolvedValueOnce({ data: [] })
      .mockResolvedValueOnce({
        data: [{ id: 'u1', name: 'Charlie', email: 'charlie@example.com', role: 'approver' }],
      });

    render(
      <ApproverSelector
        projectId="p1"
        selectedApprovers={[]}
        onSelectionChange={onSelectionChange}
      />
    );

    await waitFor(() => expect(screen.getByText(/Select From Existing Approvers/i)).toBeInTheDocument());

    const selects = screen.getAllByRole('combobox');
    await userEvent.selectOptions(selects[0], 'u1');
    const directoryPositionInput = screen.getByPlaceholderText('Position (e.g., Product Owner)');
    await userEvent.clear(directoryPositionInput);
    await userEvent.type(directoryPositionInput, 'Product Owner');
    await userEvent.click(screen.getByRole('button', { name: /Add Selected User/i }));

    expect(onSelectionChange).toHaveBeenCalledWith([
      { id: 'u1', name: 'Charlie', email: 'charlie@example.com', position: 'Product Owner' },
    ]);
  });

  it('adds custom approver when all fields are present', async () => {
    const onSelectionChange = vi.fn();

    mockedAxios.get.mockResolvedValueOnce({ data: [] }).mockResolvedValueOnce({ data: [] });

    render(
      <ApproverSelector
        projectId="p1"
        selectedApprovers={[]}
        onSelectionChange={onSelectionChange}
      />
    );

    await waitFor(() => expect(screen.getByText(/Add Additional Approver/i)).toBeInTheDocument());

    await userEvent.type(screen.getByPlaceholderText('Name'), 'Dana');
    await userEvent.type(screen.getByPlaceholderText('Email'), 'dana@example.com');
    const positionInputs = screen.getAllByPlaceholderText('Position');
    await userEvent.type(positionInputs[positionInputs.length - 1], 'Scrum Master');
    const buttons = screen.getAllByRole('button');
    await userEvent.click(buttons[buttons.length - 1]);

    expect(onSelectionChange).toHaveBeenCalled();
    const updated = onSelectionChange.mock.calls[0][0];
    expect(updated[0]).toMatchObject({
      name: 'Dana',
      email: 'dana@example.com',
      position: 'Scrum Master',
    });
  });
});
