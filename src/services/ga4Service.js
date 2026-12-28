
import ConnectedAccount from '../models/ConnectedAccount.js';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const ADMIN_API = 'https://analyticsadmin.googleapis.com/v1beta';
const DATA_API = 'https://analyticsdata.googleapis.com/v1beta';

function formatDay(value) {
  return `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`;
}

// Supported date ranges.
const DATE_RANGES = {
  7: { startDate: '7daysAgo', label: 'Last 7 complete days' },
  15: { startDate: '15daysAgo', label: 'Last 15 complete days' },
  30: { startDate: '30daysAgo', label: 'Last 30 complete days' },
  45: { startDate: '45daysAgo', label: 'Last 45 complete days' },
  90: { startDate: '90daysAgo', label: 'Last 3 months' },
  180: { startDate: '180daysAgo', label: 'Last 6 months' },
  365: { startDate: '365daysAgo', label: 'Last 12 months' },
};

// Get a valid Google Analytics access token.
export async function getGA4AccessToken(account) {
  if (
    account.accessToken &&
    account.tokenExpiresAt &&
    account.tokenExpiresAt > new Date(Date.now() + 60000)
  ) {
    return account.accessToken;
  }

  if (!account.refreshToken) {
    console.error('GA4 refresh token is missing');
    return null;
  }

  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;

  if (!clientId || !clientSecret) {
    console.error('Google OAuth credentials are missing');
    return null;
  }

  try {
    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: account.refreshToken,
        grant_type: 'refresh_token',
      }),
    });

    const data = await res.json();

    if (!res.ok || !data.access_token) {
      console.error('GA4 token refresh failed:', data.error);
      return null;
    }

    account.accessToken = data.access_token;
    account.tokenExpiresAt = new Date(
      Date.now() + (data.expires_in || 3600) * 1000
    );

    await account.save();

    return data.access_token;
  } catch (err) {
    console.error('GA4 token refresh error:', err);
    return null;
  }
}

// Get all Analytics properties accessible to the connected Google account.
export async function fetchGA4Properties(accessToken) {
  try {
    const res = await fetch(`${ADMIN_API}/accountSummaries`, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });

    if (!res.ok) {
      const error = await res.text();
      console.error('GA4 properties API error:', error);
      return [];
    }

    const data = await res.json();

    return (data.accountSummaries || []).flatMap((account) =>
      (account.propertySummaries || []).map((property) => ({
        propertyId: property.property,
        name: property.displayName || property.property,
      }))
    );
  } catch (err) {
    console.error('GA4 properties fetch error:', err);
    return [];
  }
}

// Fetch Analytics data for the selected date range.
export async function getGA4Summary(userId, days = 7) {
  try {
    const selectedDays = Number(days);
    const range = DATE_RANGES[selectedDays] || DATE_RANGES[7];

    const account = await ConnectedAccount.findOne({
      userId,
      platform: 'ga4',
      status: 'connected',
    });

    const propertyId = account?.metadata?.propertyId;

    if (!account || !propertyId) {
      return null;
    }

    const accessToken = await getGA4AccessToken(account);

    if (!accessToken) {
      return null;
    }

    const reportUrl = `${DATA_API}/${propertyId}:runReport`;

    const res = await fetch(reportUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        dateRanges: [
          {
            startDate: range.startDate,
            endDate: 'yesterday',
          },
        ],
        dimensions: [
          { name: 'date' },
        ],
        metrics: [
          { name: 'activeUsers' },
          { name: 'sessions' },
          { name: 'conversions' },
          { name: 'totalRevenue' },
        ],
        orderBys: [
          {
            dimension: {
              dimensionName: 'date',
            },
          },
        ],
      }),
    });

    if (!res.ok) {
      const error = await res.text();
      console.error('GA4 report API error:', error);
      return null;
    }

    const data = await res.json();

    const daily = (data.rows || []).map((row) => {
      const values = row.metricValues || [];

      const users = Number(values[0]?.value || 0);
      const sessions = Number(values[1]?.value || 0);
      const conversions = Number(values[2]?.value || 0);
      const revenue = Number(values[3]?.value || 0);

      return {
        date: formatDay(row.dimensionValues[0].value),
        users,
        sessions,
        conversions,
        revenue: Number(revenue.toFixed(2)),
      };
    });

    const totals = daily.reduce(
      (total, day) => ({
        users: total.users + day.users,
        sessions: total.sessions + day.sessions,
        conversions: total.conversions + day.conversions,
        revenue: total.revenue + day.revenue,
      }),
      {
        users: 0,
        sessions: 0,
        conversions: 0,
        revenue: 0,
      }
    );

    totals.revenue = Number(totals.revenue.toFixed(2));

    return {
      propertyName: account.accountName,
      propertyId,
      dateRange: range.label,
      totals,
      daily,
    };
  } catch (err) {
    console.error('GA4 summary fetch error:', err);
    return null;
  }
}
