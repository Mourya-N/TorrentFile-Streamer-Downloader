import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import App from '../App';
import { formatBytes, formatDuration } from '../lib/format';

// Mock WebSocket in jsdom
class MockWebSocket {
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onclose: (() => void) | null = null;
  close() {}
}
globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;

describe('Formatting utilities', () => {
  it('formats bytes and durations accurately', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1024 * 1024)).toBe('1.0 MB');
    expect(formatDuration(125)).toBe('2:05');
    expect(formatDuration(3665)).toBe('1:01:05');
  });
});

describe('App UI', () => {
  beforeEach(() => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ torrents: [], history: [], items: [], downloads: [], downloadsDir: '/tmp', availableDiskBytes: 1000, settings: {} }),
    }) as unknown as typeof fetch;
  });

  it('validates empty magnet submission and renders navigation tabs', async () => {
    render(<App />);
    expect(screen.getByText('Stream Torrents Instantly')).toBeInTheDocument();
    expect(screen.getByText('Library')).toBeInTheDocument();
    expect(screen.getByText('Downloads')).toBeInTheDocument();
    expect(screen.getByText('History')).toBeInTheDocument();
    expect(screen.getByText('Settings')).toBeInTheDocument();

    const submitBtn = screen.getByRole('button', { name: /Stream Now/i });
    fireEvent.click(submitBtn);
    expect(await screen.findByText(/Please paste a magnet URI/i)).toBeInTheDocument();
  });
});
