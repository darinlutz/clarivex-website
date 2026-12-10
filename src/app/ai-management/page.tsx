import type { Metadata } from 'next';
import AiManagement from '@/components/aiManagement/AiManagement';
import { AI_TABS, type AiTab } from '@/components/aiManagement/tabs';
import { requireAdminPage } from '@/lib/adminAccess';
import { getAiLockdown } from '@/lib/aiLockdown';

export const metadata: Metadata = { title: 'AI Management - Clarivex' };

// The AI Management area (docs/ai-management.md): Admins only, like the Admin and Sandbox pages. Visitors who aren't
// signed in go to Log In and everyone else gets a 404; every API route behind it checks the role again.
export default async function AiManagementPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const user = await requireAdminPage();
  const [{ tab }, lockdown] = await Promise.all([searchParams, getAiLockdown()]);
  const initialTab: AiTab = (AI_TABS as readonly string[]).includes(tab ?? '') ? (tab as AiTab) : 'overview';
  return <AiManagement initialTab={initialTab} aiLocked={lockdown.locked} userName={user.userName} />;
}
