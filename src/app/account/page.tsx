import { redirect } from 'next/navigation';
import { getCurrentUser } from '@/lib/session';
import { ACCOUNT_STATUS } from '@/lib/accountStatus';
import { isAdmin } from '@/lib/roles';
import ChangePasswordButton from '@/components/ChangePasswordButton';

// Green for a current subscription, red once it's canceled or expired,
// blue (the site color) otherwise
function statusBadgeClass(accountStatus: string): string {
  switch (accountStatus) {
    case ACCOUNT_STATUS.monthly:
    case ACCOUNT_STATUS.lifetime:
      return 'bg-green-100 text-green-700';
    case ACCOUNT_STATUS.canceled:
    case ACCOUNT_STATUS.expired:
      return 'bg-red-100 text-red-700';
    default:
      return 'bg-powder-500/15 text-powder-600';
  }
}

function formatDate(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('en-US', { dateStyle: 'long' });
}

export default async function AccountPage() {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  const isMonthly = user.accountStatus === ACCOUNT_STATUS.monthly;

  return (
    <section className="py-12 px-4 bg-gradient-to-b from-slate-100 to-white flex justify-center">
      <div className="w-full max-w-lg bg-slate-50 rounded-xl border border-slate-200 p-6 sm:p-8">
        <h1 className="text-3xl font-bold mb-2 bg-gradient-to-r from-powder-600 via-powder-500 to-powder-600 bg-clip-text text-transparent">
          My Account
        </h1>
        <p className="text-slate-600 mb-8">Your account details.</p>

        <dl className="divide-y divide-slate-200 bg-white rounded-lg border border-slate-200">
          <div className="flex justify-between gap-4 px-4 py-3">
            <dt className="text-sm font-medium text-slate-500">Name</dt>
            <dd className="text-dark-blue font-medium text-right">
              {user.userName}
            </dd>
          </div>
          <div className="flex justify-between items-center gap-4 px-4 py-3">
            <dt className="text-sm font-medium text-slate-500">Account Status</dt>
            <dd>
              <span
                className={`inline-block px-3 py-1 rounded-full text-sm font-medium ${statusBadgeClass(user.accountStatus)}`}
              >
                {user.accountStatus}
              </span>
            </dd>
          </div>
          <div className="flex justify-between items-center gap-4 px-4 py-3">
            <dt className="text-sm font-medium text-slate-500">User Role</dt>
            <dd>
              <span
                className={`inline-block px-3 py-1 rounded-full text-sm font-medium ${
                  isAdmin(user.role) ? 'bg-dark-blue text-white' : 'bg-slate-100 text-slate-700'
                }`}
              >
                {user.role}
              </span>
            </dd>
          </div>
          <div className="flex justify-between gap-4 px-4 py-3">
            <dt className="text-sm font-medium text-slate-500">Signup Date</dt>
            <dd className="text-dark-blue font-medium text-right">
              {formatDate(user.signupDate)}
            </dd>
          </div>
          {isMonthly && (
            <div className="flex justify-between gap-4 px-4 py-3">
              <dt className="text-sm font-medium text-slate-500">Subscription End Date</dt>
              <dd className="text-dark-blue font-medium text-right">
                {formatDate(user.subscriptionEndDate)}
              </dd>
            </div>
          )}
        </dl>

        <ChangePasswordButton emailAddress={user.emailAddress} />
      </div>
    </section>
  );
}
