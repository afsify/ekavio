import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { BrandMark } from '../../components/brand/Brand';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';
import { publicClient } from '../../api/client';
import type { OnboardingInspection } from '../../commercial/manualCommercial';

type EnrollmentLink = { kind: 'handoff' | 'mailbox'; secret: string };
const validSecret = /^[A-Za-z0-9_-]{43,128}$/;
const unusable = 'This onboarding invitation cannot be used. Ask the EkaVio operator for help.';
const deliveryNotice = 'If this invitation is eligible, a setup link will be sent to the approved email. Check your inbox and spam folder. Wait at least one minute before trying again.';

function Enrollment({ link }: { link: EnrollmentLink }) {
  const navigate = useNavigate();
  const submitting = useRef<AbortController | null>(null);
  const [inspection, setInspection] = useState<OnboardingInspection | null>(null);
  const [invalid, setInvalid] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [requested, setRequested] = useState(false);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [timezone, setTimezone] = useState('Asia/Kolkata');
  const mailbox = link.kind === 'mailbox';

  useEffect(() => {
    const controller = new AbortController();
    const path = mailbox ? '/public/onboarding/inspect-mailbox' : '/public/onboarding/inspect';
    const body = mailbox ? { mailboxToken: link.secret } : { token: link.secret };
    void publicClient.post<{ data: OnboardingInspection }>(path, body, { signal: controller.signal })
      .then(response => { if (!controller.signal.aborted) setInspection(response.data.data); })
      .catch(() => { if (!controller.signal.aborted) setInvalid(true); });
    return () => {
      controller.abort();
      submitting.current?.abort();
    };
  }, [link, mailbox]);

  const passwordInvalid = password.length < 12 || new TextEncoder().encode(password).length > 72 || password !== confirmPassword;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!inspection || submitting.current || (mailbox && (passwordInvalid || !timezone.trim()))) return;
    const request = new AbortController();
    submitting.current = request;
    setBusy(true);
    setError('');
    try {
      if (!mailbox) {
        await publicClient.post('/public/onboarding/request-mailbox', { token: link.secret }, { signal: request.signal });
        if (!request.signal.aborted) setRequested(true);
        return;
      }
      await publicClient.post('/public/onboarding/complete', { mailboxToken: link.secret, password, timezone }, { signal: request.signal });
      if (request.signal.aborted) return;
      setPassword('');
      setConfirmPassword('');
      navigate('/login', { replace: true, state: { accountReady: true } });
    } catch {
      if (request.signal.aborted) return;
      setError(mailbox ? 'Setup could not be completed. Check the link or ask the EkaVio operator for help.'
        : 'The request could not be confirmed. Wait one minute before trying again.');
    } finally {
      if (!request.signal.aborted) {
        submitting.current = null;
        setBusy(false);
      }
    }
  };

  if (invalid) return <p role="alert" className="mt-6">{unusable}</p>;
  if (!inspection) return <p role="status" className="mt-6">Checking the one-time link…</p>;

  return (
    <div className="mt-6 space-y-6">
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-4">
        <h2 className="font-semibold break-words">{inspection.businessName}</h2>
        <p className="mt-2 text-sm break-words">Owner: {inspection.adminDisplayName}</p>
        <p className="mt-1 text-sm">Plan: {inspection.subscription.planName ?? 'Module package'} · {inspection.subscription.billingCycle}</p>
        {inspection.subscription.addOnNames.length > 0 && <p className="mt-1 text-sm break-words">Add-ons: {inspection.subscription.addOnNames.join(', ')}</p>}
        <p className="mt-1 text-sm">Period: {new Date(inspection.subscription.startsAt).toLocaleDateString()} – {new Date(inspection.subscription.currentPeriodEndsAt).toLocaleDateString()}</p>
        <p className="mt-2 text-sm">Link expires {new Date(inspection.expiresAt).toLocaleString()}</p>
      </div>
      <form onSubmit={event => { void submit(event); }} className="space-y-4" aria-busy={busy}>
        {mailbox ? <>
          <p>Your mailbox was verified for this setup. Choose a password, then sign in with your verified email.</p>
          <Input label="Password" type="password" autoComplete="new-password" required value={password}
            helper="Use at least 12 characters and at most 72 UTF-8 bytes."
            onChange={event => setPassword(event.target.value)} />
          <Input label="Confirm password" type="password" autoComplete="new-password" required value={confirmPassword}
            onChange={event => setConfirmPassword(event.target.value)}
            error={confirmPassword && password !== confirmPassword ? 'Passwords do not match' : undefined} />
          <Input label="Main branch timezone" value={timezone} maxLength={100} required onChange={event => setTimezone(event.target.value)} />
        </> : <p>Request a separate setup link at the email address approved for this workspace. Use that link to choose your password.</p>}
        <Button type="submit" className="w-full" disabled={mailbox && (passwordInvalid || !timezone.trim())} isLoading={busy}>
          {mailbox ? 'Create my workspace' : requested ? 'Request another setup link' : 'Send setup link'}
        </Button>
        {requested && <p role="status" aria-atomic="true">{deliveryNotice}</p>}
        {error && <p role="alert">{error}</p>}
      </form>
      {!mailbox && <Link className="public-text-link" to="/login">Sign in to an existing account</Link>}
    </div>
  );
}

export default function OnboardingPage() {
  const [current, setCurrent] = useState<{ version: number; link: EnrollmentLink | null }>({ version: 0, link: null });
  useLayoutEffect(() => {
    const read = () => {
      if (!window.location.hash) return;
      const fragment = new URLSearchParams(window.location.hash.slice(1));
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
      const entries = [...fragment];
      const entry = entries.length === 1 ? entries[0] : undefined;
      let link: EnrollmentLink | null = null;
      if (entry && validSecret.test(entry[1])) {
        if (entry[0] === 'mailbox') link = { kind: 'mailbox', secret: entry[1] };
        if (entry[0] === 'token') link = { kind: 'handoff', secret: entry[1] };
      }
      setCurrent(previous => ({ version: previous.version + 1, link }));
    };
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);

  return (
    <section className="flex min-h-[calc(100vh-4rem)] items-center justify-center px-4 py-12">
      <div className="w-full max-w-xl rounded-3xl border border-[var(--border)] bg-[var(--surface-elevated)] p-5 text-[var(--text)] shadow-xl sm:p-8">
        <div className="flex items-center gap-3">
          <BrandMark />
          <h1 className="text-2xl font-bold">Complete EkaVio onboarding</h1>
        </div>
        {current.link ? <Enrollment key={current.version} link={current.link} /> :
          <p role="alert" className="mt-6">The onboarding link is missing or invalid. Ask the EkaVio operator for help.</p>}
      </div>
    </section>
  );
}
