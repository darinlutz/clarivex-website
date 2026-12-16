'use client';

import { useState } from 'react';
import { MIN_PASSWORD_LENGTH } from '@/lib/passwordRules';

const inputClass =
  'w-full px-4 py-3 bg-white border border-slate-300 rounded-lg text-dark-blue placeholder-slate-400 focus:outline-none focus:border-powder-600 focus:ring-1 focus:ring-powder-500 transition-colors';
const labelClass = 'block text-sm font-medium text-dark-blue mb-2';
const primaryButtonClass =
  'px-6 py-3 rounded-lg bg-gradient-to-r from-powder-500 to-powder-600 text-white font-semibold hover:shadow-lg transition-all disabled:opacity-60';
const secondaryButtonClass =
  'px-6 py-3 rounded-lg border border-slate-300 bg-white text-dark-blue font-semibold hover:bg-slate-100 transition-colors disabled:opacity-60';
const linkClass = 'text-sm text-powder-600 hover:underline font-medium disabled:opacity-60';

type ResetState = { status: 'idle' | 'sending' | 'sent' } | { status: 'error'; message: string };

// The Account page's Change Password button and Forgot Password link.
// Change Password opens a form for the current password and the new one twice
// (PUT /api/account/password); afterwards every other browser and device is
// signed out and this one stays signed in. Forgot Password emails a reset link
// to the account's own address (POST /api/auth/forgot-password, the same flow
// as the Log In page's).
export default function ChangePasswordButton({ emailAddress }: { emailAddress: string }) {
  const [open, setOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const [reset, setReset] = useState<ResetState>({ status: 'idle' });

  const close = () => {
    if (saving) return;
    setOpen(false);
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setError('');
    setDone(false);
  };

  const sendResetLink = async () => {
    setReset({ status: 'sending' });
    try {
      const response = await fetch('/api/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ emailAddress }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Failed to send reset email');
      setReset({ status: 'sent' });
    } catch (err) {
      setReset({ status: 'error', message: err instanceof Error ? err.message : 'Failed to send reset email' });
    }
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (newPassword !== confirmPassword) {
      setError('The new passwords don’t match');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const response = await fetch('/api/account/password', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Failed to change your password');
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to change your password');
    } finally {
      setSaving(false);
    }
  };

  const resetMessage =
    reset.status === 'sent' ? (
      <p className="p-3 rounded-lg bg-green-50 border border-green-200 text-green-700 text-sm">
        We sent a password reset link to {emailAddress}. It expires in 1 hour.
      </p>
    ) : reset.status === 'error' ? (
      <p className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-sm">{reset.message}</p>
    ) : null;

  const forgotLink = (
    <button type="button" onClick={sendResetLink} disabled={reset.status === 'sending'} className={linkClass}>
      {reset.status === 'sending' ? 'Sending reset link...' : 'Forgot password?'}
    </button>
  );

  return (
    <div className="mt-6 space-y-3">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <button type="button" onClick={() => setOpen(true)} className={primaryButtonClass}>
          Change Password
        </button>
        {forgotLink}
      </div>
      {!open && resetMessage}

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 px-4"
          onClick={close}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="changePasswordTitle"
            className="w-full max-w-md bg-white rounded-xl border border-slate-200 shadow-xl p-6 sm:p-8"
            onClick={(event) => event.stopPropagation()}
          >
            <h2 id="changePasswordTitle" className="text-2xl font-bold text-dark-blue">
              {done ? 'Your password has been changed' : 'Change Password'}
            </h2>
            {done ? (
              <>
                <p className="mt-2 text-slate-600">
                  You’ve been signed out on every other browser and device. You’re still signed in here.
                </p>
                <button type="button" autoFocus onClick={close} className={`mt-6 w-full ${primaryButtonClass}`}>
                  Done
                </button>
              </>
            ) : (
              <form onSubmit={handleSubmit} className="mt-6 space-y-5">
                <div>
                  <label htmlFor="currentPassword" className={labelClass}>
                    Current Password
                  </label>
                  <input
                    id="currentPassword"
                    type="password"
                    autoComplete="current-password"
                    autoFocus
                    required
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    className={inputClass}
                  />
                  <div className="mt-2 text-right">{forgotLink}</div>
                </div>
                <div>
                  <label htmlFor="newPassword" className={labelClass}>
                    New Password{' '}
                    <span className="font-normal text-slate-500">(at least {MIN_PASSWORD_LENGTH} characters)</span>
                  </label>
                  <input
                    id="newPassword"
                    type="password"
                    autoComplete="new-password"
                    required
                    minLength={MIN_PASSWORD_LENGTH}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    className={inputClass}
                  />
                </div>
                <div>
                  <label htmlFor="confirmNewPassword" className={labelClass}>
                    Confirm New Password
                  </label>
                  <input
                    id="confirmNewPassword"
                    type="password"
                    autoComplete="new-password"
                    required
                    minLength={MIN_PASSWORD_LENGTH}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    className={inputClass}
                  />
                </div>

                {resetMessage}
                {error && (
                  <p className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-sm">{error}</p>
                )}

                <div className="flex justify-end gap-3">
                  <button type="button" onClick={close} disabled={saving} className={secondaryButtonClass}>
                    Cancel
                  </button>
                  <button type="submit" disabled={saving} className={primaryButtonClass}>
                    {saving ? 'Saving...' : 'Change Password'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
