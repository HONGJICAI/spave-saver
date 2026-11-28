import { render, screen, fireEvent } from '@testing-library/svelte';
import ScanProgress from './ScanProgress.svelte';

describe('ScanProgress', () => {
  it('shows a starting state before the first update', () => {
    render(ScanProgress, { progress: null, cancelling: false, onCancel: () => {} });

    expect(screen.getByText('Starting scan…')).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow');
  });

  it('shows a running count without a percentage while discovering', () => {
    render(ScanProgress, {
      progress: { phase: 'discovering', files_found: 1234, current_path: '/photos/a.png' },
      cancelling: false,
      onCancel: () => {},
    });

    expect(screen.getByText('Finding files…')).toBeInTheDocument();
    expect(screen.getByTestId('scan-progress-detail')).toHaveTextContent(/1,?234 files found/);
    expect(screen.getByTestId('scan-progress-detail')).not.toHaveTextContent('%');
    expect(screen.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow');
    expect(screen.getByText('/photos/a.png')).toBeInTheDocument();
  });

  it('uses the singular for a single file found', () => {
    render(ScanProgress, {
      progress: { phase: 'discovering', files_found: 1, current_path: '/a.png' },
      cancelling: false,
      onCancel: () => {},
    });
    expect(screen.getByTestId('scan-progress-detail')).toHaveTextContent('1 file found');
  });

  it('shows checked / total and a percentage while inspecting', () => {
    render(ScanProgress, {
      progress: { phase: 'inspecting', checked: 3, total: 12, current_path: '/comics/vol1.cbz' },
      cancelling: false,
      onCancel: () => {},
    });

    expect(screen.getByText('Checking files…')).toBeInTheDocument();
    expect(screen.getByTestId('scan-progress-detail')).toHaveTextContent('3 / 12 (25%)');
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '25');
  });

  it('treats an inspecting phase with no candidates as complete', () => {
    render(ScanProgress, {
      progress: { phase: 'inspecting', checked: 0, total: 0, current_path: '' },
      cancelling: false,
      onCancel: () => {},
    });
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '100');
  });

  it('calls onCancel when Cancel is clicked', async () => {
    const onCancel = vi.fn();
    render(ScanProgress, { progress: null, cancelling: false, onCancel });

    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('disables the button while a cancel is pending', () => {
    render(ScanProgress, {
      progress: { phase: 'inspecting', checked: 1, total: 4, current_path: '/a.png' },
      cancelling: true,
      onCancel: () => {},
    });

    expect(screen.getByText('Stopping scan…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancelling…' })).toBeDisabled();
  });
});
