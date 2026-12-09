import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PeerLocationBadge, PeerProfileCard, safeIpArea } from './PeerInfo';

describe('peer information', () => {
  const profile = { gender: 'male', age: 25, city: '高雄市', bio: '你好', ip_area: '台灣・台北市' };
  it('only displays a coarse area and explains uncertainty', () => {
    expect(safeIpArea('192.0.2.1')).toBe('未知地區');
    expect(safeIpArea('2001:db8::1')).toBe('未知地區');
    expect(safeIpArea('台灣・台北市')).toBe('台灣・台北市');
    render(<PeerLocationBadge area={profile.ip_area} />);
    fireEvent.click(screen.getByRole('button', { name: /IP 推估地區/ }));
    expect(screen.getByRole('status')).toHaveTextContent('並非實際所在地');
  });
  it('collapses after 10 seconds, and manual reopening stays open', () => {
    vi.useFakeTimers();
    try {
      render(<PeerProfileCard profile={profile} distanceKm={5} />);
      const toggle = screen.getByRole('button', { name: /對方檔案/ });
      expect(toggle).toHaveAttribute('aria-expanded', 'true');
      act(() => { vi.advanceTimersByTime(9999); });
      expect(toggle).toHaveAttribute('aria-expanded', 'true');
      act(() => { vi.advanceTimersByTime(1); });
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      expect(screen.getByText('高雄市')).not.toBeVisible();
      fireEvent.click(toggle);
      act(() => { vi.advanceTimersByTime(12000); });
      expect(toggle).toHaveAttribute('aria-expanded', 'true');
      fireEvent.click(toggle);
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
    } finally { vi.useRealTimers(); }
  });
});
