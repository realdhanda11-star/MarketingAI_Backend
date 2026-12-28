
import ConnectedAccount from '../models/ConnectedAccount.js';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_ADS_API_VERSION = 'v26';

// Get saved Google account tokens
async function getTokensForUser(userId) {
  if (!userId) {
    return {
      refreshToken: process.env.GOOGLE_ADS_REFRESH_TOKEN || null,
      accessToken: null,
      tokenExpiresAt: null,
    };
  }

  const account = await ConnectedAccount.findOne({
    userId,
    platform: 'google-ads',
  });

  if (!account || account.status !== 'connected') {
    console.error('Google Ads account is not connected');

    return {
      refreshToken: null,
      accessToken: null,
      tokenExpiresAt: null,
    };
  }

  return {
    refreshToken: account.refreshToken || null,
    accessToken: account.accessToken || null,
    tokenExpiresAt: account.tokenExpiresAt || null,
  };
}

// Refresh Google access token
async function refreshGoogleAccessToken(
  clientId,
  clientSecret,
  refreshTokenValue
) {
  if (!refreshTokenValue) {
    console.error('Google refresh token is missing');
    return null;
  }

  try {
    const body = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshTokenValue,
      grant_type: 'refresh_token',
    });

    const response = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body,
    });

    const data = await response.json();

    if (!response.ok) {
      console.error('Google token refresh error:', data);
      return null;
    }

    return data.access_token || null;
  } catch (error) {
    console.error('Google token refresh failed:', error.message);
    return null;
  }
}

// Get a valid Google access token
async function getAccessToken(userId) {
  const clientId =
    process.env.GOOGLE_CLIENT_ID ||
    process.env.GOOGLE_ADS_CLIENT_ID;

  const clientSecret =
    process.env.GOOGLE_CLIENT_SECRET ||
    process.env.GOOGLE_ADS_CLIENT_SECRET;

  if (!clientId || !clientSecret) {
    console.error('Google OAuth credentials are missing');
    return null;
  }

  const {
    refreshToken,
    accessToken,
    tokenExpiresAt,
  } = await getTokensForUser(userId);

  if (
    accessToken &&
    tokenExpiresAt &&
    new Date(tokenExpiresAt).getTime() >
      Date.now() + 60000
  ) {
    return accessToken;
  }

  if (!refreshToken) {
    console.error('No Google refresh token found. Reconnect Google Ads.');
    return null;
  }

  return refreshGoogleAccessToken(
    clientId,
    clientSecret,
    refreshToken
  );
}

// Get Google Ads Customer ID
function getCustomerId() {
  return (process.env.GOOGLE_ADS_CUSTOMER_ID || '')
    .replace(/-/g, '');
}

// Get the reporting date range.
// Google Ads reporting supports up to 11 years of historical data.
function getReportingDateRange() {
  const end = new Date();
  const start = new Date(end);

  start.setFullYear(start.getFullYear() - 11);

  const formatDate = (date) => {
    return [
      date.getFullYear(),
      String(date.getMonth() + 1).padStart(2, '0'),
      String(date.getDate()).padStart(2, '0'),
    ].join('-');
  };

  return {
    startDate: formatDate(start),
    endDate: formatDate(end),
  };
}

// Make Google Ads API request
async function googleAdsRequest(customerId, accessToken, query) {
  const url =
    `https://googleads.googleapis.com/${GOOGLE_ADS_API_VERSION}` +
    `/customers/${customerId}/googleAds:search`;

  const headers = {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
  };

  const loginCustomerId =
    process.env.GOOGLE_ADS_LOGIN_CUSTOMER_ID;

  if (loginCustomerId) {
    headers['login-customer-id'] =
      loginCustomerId.replace(/-/g, '');
  }

  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ query }),
  });

  const data = await response.json();

  if (!response.ok) {
    console.error(
      'Google Ads API error:',
      response.status,
      JSON.stringify(data, null, 2)
    );

    return null;
  }

  const results = data.results || [];

  console.log('Google Ads customer ID:', customerId);
  console.log('Google Ads records received:', results.length);

  return results;
}

// Get Google Ads campaigns
export async function getGoogleAdsCampaigns(opts = {}) {
  console.log('Fetching Google Ads campaigns...');

  const userId = opts.userId || null;
  const customerId = getCustomerId();

  if (!customerId) {
    console.error('Missing GOOGLE_ADS_CUSTOMER_ID in .env');
    return null;
  }

  const accessToken = await getAccessToken(userId);

  if (!accessToken) {
    console.error('Could not get Google Ads access token');
    return null;
  }

  const { startDate, endDate } = getReportingDateRange();

  // Fetch metrics separately for each campaign.
  // Include paused campaigns as well as enabled campaigns.
  const query = `
    SELECT
      campaign.id,
      campaign.name,
      campaign.status,
      campaign_budget.amount_micros,
      metrics.cost_micros,
      metrics.conversions,
      metrics.conversions_value,
      metrics.clicks,
      metrics.impressions,
      metrics.ctr,
      metrics.average_cpc,
      metrics.cost_per_conversion
    FROM campaign
    WHERE campaign.status IN ('ENABLED', 'PAUSED')
      AND segments.date BETWEEN '${startDate}' AND '${endDate}'
    ORDER BY metrics.cost_micros DESC
    LIMIT 100
  `;

  try {
    const results = await googleAdsRequest(
      customerId,
      accessToken,
      query
    );

    if (results === null) {
      console.error('Google Ads campaign request failed');
      return null;
    }

    const campaigns = results.map((r) => {
      const metrics = r.metrics || {};
      const campaign = r.campaign || {};

      // Actual campaign spend
      const spend =
        Number(metrics.costMicros || 0) / 1000000;

      // Conversion value reported by Google Ads
      const revenue =
        Number(metrics.conversionsValue || 0);

      const clicks = Number(metrics.clicks || 0);
      const impressions = Number(metrics.impressions || 0);
      const conversions = Number(metrics.conversions || 0);

      // Daily budget is NOT actual spend
      const dailyBudget =
        Number(r.campaignBudget?.amountMicros || 0) / 1000000;

      const ctr = Number(metrics.ctr || 0) * 100;

      const cpc =
        Number(metrics.averageCpc || 0) / 1000000;

      const cpa =
        Number(metrics.costPerConversion || 0) / 1000000;

      return {
        externalId: String(campaign.id || ''),
        name: campaign.name || 'Unknown',
        platform: 'google-ads',

        status:
          campaign.status === 'ENABLED'
            ? 'active'
            : campaign.status === 'PAUSED'
              ? 'paused'
              : 'ended',

        dailyBudget: Number(dailyBudget.toFixed(2)),

        spend: Number(spend.toFixed(2)),
        revenue: Number(revenue.toFixed(2)),

        roas:
          spend > 0
            ? Number((revenue / spend).toFixed(2))
            : 0,

        clicks,
        impressions,
        ctr: Number(ctr.toFixed(2)),
        cpc: Number(cpc.toFixed(2)),
        conversions: Number(conversions.toFixed(2)),
        cpa: Number(cpa.toFixed(2)),
      };
    });

    console.log(
      'Google Ads campaigns fetched:',
      campaigns.length
    );

    console.table(
      campaigns.map((campaign) => ({
        name: campaign.name,
        status: campaign.status,
        dailyBudget: campaign.dailyBudget,
        spend: campaign.spend,
        revenue: campaign.revenue,
        clicks: campaign.clicks,
        conversions: campaign.conversions,
      }))
    );

    return campaigns;
  } catch (error) {
    console.error('Google Ads campaigns error:', error);
    return null;
  }
}


// Get actual daily Google Ads performance for the last 7 days
export async function getGoogleAdsDailyPerformance(opts = {}) {
  console.log('Fetching Google Ads daily performance...');

  const userId = opts.userId || null;
  const customerId = getCustomerId();

  if (!customerId) {
    console.error('Missing GOOGLE_ADS_CUSTOMER_ID in .env');
    return null;
  }

  const accessToken = await getAccessToken(userId);

  if (!accessToken) {
    console.error('Could not get Google Ads access token');
    return null;
  }

  const query = `
    SELECT
      segments.date,
      metrics.cost_micros,
      metrics.conversions_value,
      metrics.clicks,
      metrics.impressions,
      metrics.conversions
    FROM campaign
    WHERE segments.date DURING LAST_7_DAYS
      AND campaign.status IN ('ENABLED', 'PAUSED')
    ORDER BY segments.date ASC
  `;

  try {
    const results = await googleAdsRequest(
      customerId,
      accessToken,
      query
    );

    if (results === null) {
      console.error('Google Ads daily performance request failed');
      return null;
    }

    // Combine metrics from all campaigns for each date.
    const dailyTotals = {};

    for (const row of results) {
      const date = row.segments?.date;

      if (!date) continue;

      if (!dailyTotals[date]) {
        dailyTotals[date] = {
          date,
          spend: 0,
          revenue: 0,
          clicks: 0,
          impressions: 0,
          conversions: 0,
        };
      }

      const metrics = row.metrics || {};
      const day = dailyTotals[date];

      day.spend += Number(metrics.costMicros || 0) / 1000000;
      day.revenue += Number(metrics.conversionsValue || 0);
      day.clicks += Number(metrics.clicks || 0);
      day.impressions += Number(metrics.impressions || 0);
      day.conversions += Number(metrics.conversions || 0);
    }

    const performance = Object.values(dailyTotals)
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((day) => ({
        date: day.date,
        spend: Number(day.spend.toFixed(2)),
        revenue: Number(day.revenue.toFixed(2)),
        roas: day.spend > 0
          ? Number((day.revenue / day.spend).toFixed(5))
          : 0,
        clicks: day.clicks,
        impressions: day.impressions,
        conversions: Number(day.conversions.toFixed(2)),
      }));

    console.log('Google Ads daily performance received:', performance.length);
    console.table(performance);

    return performance;
  } catch (error) {
    console.error('Google Ads daily performance error:', error);
    return null;
  }
}


// Get Google Ads keywords
export async function getGoogleAdsKeywords(opts = {}) {
  console.log('Fetching Google Ads keywords...');

  const userId = opts.userId || null;
  const customerId = getCustomerId();

  if (!customerId) {
    console.error('Missing GOOGLE_ADS_CUSTOMER_ID in .env');
    return null;
  }

  const accessToken = await getAccessToken(userId);

  if (!accessToken) {
    console.error('Could not get Google Ads access token');
    return null;
  }

  const query = `
    SELECT
      ad_group_criterion.keyword.text,
      ad_group_criterion.keyword.match_type,
      ad_group_criterion.status,
      metrics.clicks,
      metrics.impressions,
      metrics.ctr,
      metrics.average_cpc,
      metrics.cost_micros,
      metrics.conversions,
      metrics.cost_per_conversion
    FROM keyword_view
    WHERE segments.date DURING LAST_7_DAYS
    ORDER BY metrics.cost_micros DESC
    LIMIT 30
  `;

  try {
    const results = await googleAdsRequest(
      customerId,
      accessToken,
      query
    );

    if (results === null) {
      return null;
    }

    return results.map((r) => {
      const metrics = r.metrics || {};

      const cost =
        Number(metrics.costMicros || 0) / 1000000;

      const cpc =
        Number(metrics.averageCpc || 0) / 1000000;

      const cpa =
        Number(metrics.costPerConversion || 0) / 1000000;

      return {
        keyword: r.adGroupCriterion?.keyword?.text || '',

        matchType:
          r.adGroupCriterion?.keyword?.matchType || 'BROAD',

        clicks: Number(metrics.clicks || 0),
        impressions: Number(metrics.impressions || 0),

        ctr: Number(
          (Number(metrics.ctr || 0) * 100).toFixed(2)
        ),

        cpc: Number(cpc.toFixed(2)),
        cost: Number(cost.toFixed(2)),

        conversions: Number(
          Number(metrics.conversions || 0).toFixed(2)
        ),

        cpa: Number(cpa.toFixed(2)),

        status:
          r.adGroupCriterion?.status === 'ENABLED'
            ? 'active'
            : 'paused',
      };
    });
  } catch (error) {
    console.error('Google Ads keywords error:', error);
    return null;
  }
}
