import { JWT } from 'google-auth-library';
import { addDays, type CalendarEvent } from './weeklyReport';

// Google Calendar events for the Admin page's Weekly Tasks, read-only.
//
// The site reads the calendar as a Google service account that the owner has
// shared the calendar with ("See all event details"). Google expands
// repeating events (singleEvents=true), so each occurrence, including one
// that was moved or cancelled, comes back as its own event.
//
// Environment:
//   GOOGLE_CALENDAR_ID                  The calendar to read; several may be given, separated by commas
//   GOOGLE_SERVICE_ACCOUNT_EMAIL        client_email from the service account's JSON key
//   GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY  private_key from the same file (literal \n's are fine)
//   WEEKLY_TASKS_TIME_ZONE              e.g. America/New_York: which day and time events land on (the server runs on UTC)

const SCOPE = 'https://www.googleapis.com/auth/calendar.readonly';
const MAX_PAGES = 10;

export type CalendarWeek = {
  // false when the env vars aren't set: the week is just tasks, with no error
  configured: boolean;
  events: CalendarEvent[];
  // Set when the calendar is configured but some or all events couldn't be loaded
  error: string | null;
};

type GoogleEventTime = { date?: string; dateTime?: string; timeZone?: string };
type GoogleEvent = {
  id: string;
  status?: string;
  summary?: string;
  start?: GoogleEventTime;
  end?: GoogleEventTime;
  attendees?: { email?: string; self?: boolean; responseStatus?: string }[];
};

function config() {
  const calendarIds = (process.env.GOOGLE_CALENDAR_ID || '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL?.trim();
  const key = process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY?.replace(/\\n/g, '\n');
  const timeZone = process.env.WEEKLY_TASKS_TIME_ZONE?.trim() || 'UTC';
  if (!calendarIds.length || !email || !key) return null;
  return { calendarIds, email, key, timeZone };
}

export function isGoogleCalendarConfigured(): boolean {
  return config() !== null;
}

let client: { email: string; jwt: JWT } | null = null;

function authClient(email: string, key: string): JWT {
  if (!client || client.email !== email) {
    client = { email, jwt: new JWT({ email, key, scopes: [SCOPE] }) };
  }
  return client.jwt;
}

// An instant -> its 'YYYY-MM-DD' and 'HH:MM' in the given time zone
function localParts(instant: string, timeZone: string): { date: string; time: string } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(instant))
      .map((part) => [part.type, part.value])
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

function toCalendarEvent(event: GoogleEvent, calendarId: string, timeZone: string): CalendarEvent | null {
  if (event.status === 'cancelled' || !event.start || !event.end) return null;
  // Leave out invitations the calendar's owner declined
  const own = event.attendees?.find((attendee) => attendee.self || attendee.email === calendarId);
  if (own?.responseStatus === 'declined') return null;

  const title = event.summary?.trim() || '(No title)';
  const id = `${calendarId}:${event.id}`;

  // All-day: Google's end date is the day after the last day
  if (event.start.date && event.end.date) {
    const endDate = event.end.date > event.start.date ? addDays(event.end.date, -1) : event.start.date;
    return { id, title, startDate: event.start.date, endDate, startTime: null, endTime: null };
  }
  if (!event.start.dateTime || !event.end.dateTime) return null;

  const start = localParts(event.start.dateTime, timeZone);
  const end = localParts(event.end.dateTime, timeZone);
  // An event ending exactly at midnight belongs to the day before
  if (end.time === '00:00' && end.date > start.date) end.date = addDays(end.date, -1);
  return { id, title, startDate: start.date, endDate: end.date, startTime: start.time, endTime: end.time };
}

async function fetchCalendar(
  jwt: JWT,
  calendarId: string,
  timeZone: string,
  timeMin: string,
  timeMax: string
): Promise<CalendarEvent[]> {
  const { token } = await jwt.getAccessToken();
  if (!token) throw new Error('Google did not return an access token');

  const events: CalendarEvent[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const params = new URLSearchParams({
      singleEvents: 'true',
      orderBy: 'startTime',
      timeMin,
      timeMax,
      timeZone,
      maxResults: '250',
    });
    if (pageToken) params.set('pageToken', pageToken);
    const response = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events?${params}`,
      { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000), cache: 'no-store' }
    );
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const reason = data?.error?.message || `HTTP ${response.status}`;
      if (response.status === 404) {
        throw new Error(`Calendar ${calendarId} wasn't found. Is it shared with the service account?`);
      }
      throw new Error(`Calendar ${calendarId}: ${reason}`);
    }
    for (const item of (data.items ?? []) as GoogleEvent[]) {
      const event = toCalendarEvent(item, calendarId, timeZone);
      if (event) events.push(event);
    }
    pageToken = data.nextPageToken;
    if (!pageToken) break;
  }
  return events;
}

// The events touching the week that starts on `monday` ('YYYY-MM-DD'), in the
// Weekly Tasks time zone. Never throws: problems come back in `error`, so the
// week can still print with just the tasks.
export async function getCalendarWeek(monday: string): Promise<CalendarWeek> {
  const settings = config();
  if (!settings) return { configured: false, events: [], error: null };

  try {
    new Intl.DateTimeFormat('en-US', { timeZone: settings.timeZone });
  } catch {
    return { configured: true, events: [], error: `WEEKLY_TASKS_TIME_ZONE "${settings.timeZone}" isn't a time zone` };
  }

  // A day of margin on each side covers every time zone offset; events
  // outside the week are dropped below once they're in local time
  const sunday = addDays(monday, 6);
  const timeMin = `${addDays(monday, -1)}T00:00:00Z`;
  const timeMax = `${addDays(monday, 8)}T00:00:00Z`;

  const jwt = authClient(settings.email, settings.key);
  const results = await Promise.allSettled(
    settings.calendarIds.map((id) => fetchCalendar(jwt, id, settings.timeZone, timeMin, timeMax))
  );

  const events: CalendarEvent[] = [];
  const errors: string[] = [];
  for (const result of results) {
    if (result.status === 'fulfilled') events.push(...result.value);
    else errors.push(result.reason instanceof Error ? result.reason.message : String(result.reason));
  }
  if (errors.length) console.error('Google Calendar error:', errors.join('; '));

  const inWeek = events
    .filter((event) => event.endDate >= monday && event.startDate <= sunday)
    .sort(
      (a, b) =>
        a.startDate.localeCompare(b.startDate) ||
        (a.startTime ?? '').localeCompare(b.startTime ?? '') ||
        a.title.localeCompare(b.title)
    );
  return { configured: true, events: inWeek, error: errors.length ? errors.join(' ') : null };
}
