import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import OnboardingPage from '../pages/Onboarding/OnboardingPage';

const post = vi.hoisted(() => vi.fn());
vi.mock('../api/client', () => ({ publicClient: { post } }));
const handoff = 'H'.repeat(43);
const mailbox = 'M'.repeat(43);
const inspection = { businessName: 'Synthetic Clinic', adminDisplayName: 'Synthetic Owner',
  expiresAt: '2027-01-01T00:00:00.000Z', subscription: { planName: 'Pilot Core', billingCycle: 'monthly',
    addOnNames: [], startsAt: '2026-12-01T00:00:00.000Z', currentPeriodEndsAt: '2027-01-01T00:00:00.000Z' } };
const open = (fragment: string) => {
  window.history.replaceState(null, '', '/onboarding' + fragment);
  render(<MemoryRouter initialEntries={['/onboarding']}><Routes>
    <Route path="/onboarding" element={<OnboardingPage />} />
    <Route path="/login" element={<h1>Explicit sign-in</h1>} />
  </Routes></MemoryRouter>);
};
beforeEach(() => { post.mockReset(); });

it('scrubs the handoff, requests mail generically and never opens password setup', async () => {
  post.mockResolvedValue({ data: { data: inspection } });
  open('#token=' + handoff);
  const send = await screen.findByRole('button', { name: 'Send setup link' });
  expect(window.location.hash).toBe('');
  expect(screen.queryByLabelText('Password', { exact: true })).toBeNull();
  fireEvent.click(send);
  expect((await screen.findByRole('status')).textContent).toContain('email delivery is enabled');
  expect(post).toHaveBeenLastCalledWith('/public/onboarding/request-mailbox', { token: handoff }, expect.any(Object));
  expect(screen.queryByLabelText(/email/i)).toBeNull();
});

it('opens password setup only after server inspection and then requires sign-in', async () => {
  post.mockResolvedValue({ data: { data: inspection } });
  open('#mailbox=' + mailbox);
  const password = await screen.findByLabelText('Password', { exact: true });
  const confirmation = screen.getByLabelText('Confirm password', { exact: true });
  const submit = screen.getByRole('button', { name: 'Create my workspace' });
  expect(window.location.hash).toBe('');
  expect(password.getAttribute('aria-describedby')).toBeTruthy();
  expect(submit.hasAttribute('disabled')).toBe(true);
  fireEvent.change(password, { target: { value: 'synthetic password' } });
  fireEvent.change(confirmation, { target: { value: 'mismatched password' } });
  expect(submit.hasAttribute('disabled')).toBe(true);
  fireEvent.change(confirmation, { target: { value: 'synthetic password' } });
  fireEvent.click(submit);
  await screen.findByRole('heading', { name: 'Explicit sign-in' });
  expect(post).toHaveBeenLastCalledWith('/public/onboarding/complete',
    { mailboxToken: mailbox, password: 'synthetic password', timezone: 'Asia/Kolkata' }, expect.any(Object));
});

it('does not render password controls after invalid mailbox proof', async () => {
  post.mockRejectedValue(new Error('invalid'));
  open('#mailbox=' + mailbox);
  expect((await screen.findByRole('alert')).textContent).toContain('cannot be used');
  expect(screen.queryByLabelText('Password', { exact: true })).toBeNull();
});

it('rejects ambiguous mixed-purpose fragments without sending either secret', () => {
  open('#token=' + handoff + '&mailbox=' + mailbox);
  expect(window.location.hash).toBe('');
  expect(screen.getByRole('alert').textContent).toContain('missing or invalid');
  expect(post).not.toHaveBeenCalled();
});
