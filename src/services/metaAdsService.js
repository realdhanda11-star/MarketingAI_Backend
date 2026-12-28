
import ConnectedAccount from '../models/ConnectedAccount.js';

const API_VERSION = 'v27.0';
const API_BASE = `https://graph.facebook.com/${API_VERSION}`;

async function getCredentials(userId) {
  if (!userId) {
    const token = process.env.META_ACCESS_TOKEN;
    const accountId = process.env.META_AD_ACCOUNT_ID;

    if (!token || !accountId) return null;

    return {
      token,
      accountId: normalizeAccountId(accountId),
    };
  }

  const account = await ConnectedAccount.findOne({
    userId,
    platform: 'meta-ads',
  });

  if (
    !account ||
    account.status !== 'connected' ||
    !account.accessToken
  ) {
    return null;
  }

  const accountId =
    account.metadata?.adAccountId ||
    process.env.META_AD_ACCOUNT_ID;

  if (!accountId) return null;

  return {
    token: account.accessToken,
    accountId: normalizeAccountId(accountId),
  };
}

function normalizeAccountId(id) {
  const cleanId = String(id).trim().replace(/^act_/, '');
  return `act_${cleanId}`;
}

async function metaRequest(url) {
  const response = await fetch(url);
  const data = await response.json();

  if (!response.ok) {
    console.error('Meta API error:', data.error || data);
    throw new Error(
      data.error?.message || 'Meta API request failed'
    );
  }

  return data;
}

function getActionValue(actions, types) {
  const action = actions?.find((item) =>
    types.includes(item.action_type)
  );

  return Number(action?.value || 0);
}

function mapCampaign(campaign, insight = {}) {
  const spend = Number(insight.spend || 0);
  const clicks = Number(insight.clicks || 0);
  const impressions = Number(insight.impressions || 0);

  const purchases = getActionValue(insight.actions, [
    'purchase',
    'omni_purchase',
    'offsite_conversion.fb_pixel_purchase',
  ]);

  const revenue = getActionValue(insight.action_values, [
    'purchase',
    'omni_purchase',
    'offsite_conversion.fb_pixel_purchase',
  ]);

  const conversions = purchases;

  const ctr = Number(
    insight.ctr ||
    (impressions > 0 ? (clicks / impressions) * 100 : 0)
  );

  const cpc = Number(
    insight.cpc ||
    (clicks > 0 ? spend / clicks : 0)
  );

  const cpa = conversions > 0 ? spend / conversions : 0;
  const roas = spend > 0 ? revenue / spend : 0;

  return {
    _id: `meta-${campaign.id}`,
    externalId: String(campaign.id),
    name: campaign.name || insight.campaign_name || 'Unknown',
    platform: 'meta-ads',

    status:
      campaign.effective_status === 'ACTIVE' ||
      campaign.status === 'ACTIVE'
        ? 'active'
        : 'paused',

    spend: Number(spend.toFixed(2)),
    revenue: Number(revenue.toFixed(2)),
    roas: Number(roas.toFixed(2)),
    clicks,
    impressions,
    ctr: Number(ctr.toFixed(2)),
    cpc: Number(cpc.toFixed(2)),
    conversions,
    cpa: Number(cpa.toFixed(2)),
    frequency: Number(insight.frequency || 0),
  };
}

export async function getMetaAdsCampaigns(opts = {}) {
  const creds = await getCredentials(opts.userId);

  if (!creds) {
    throw new Error('Meta Ads account or access token not found');
  }

  try {
    // 1. Fetch campaign names and statuses.
    const campaignsUrl = new URL(
      `${API_BASE}/${creds.accountId}/campaigns`
    );

    campaignsUrl.searchParams.set(
      'fields',
      'id,name,status,effective_status,daily_budget,lifetime_budget'
    );

    campaignsUrl.searchParams.set('limit', '100');
    campaignsUrl.searchParams.set('access_token', creds.token);

    const campaignData = await metaRequest(campaignsUrl);

    // 2. Fetch lifetime campaign performance.
    const insightsUrl = new URL(
      `${API_BASE}/${creds.accountId}/insights`
    );

    insightsUrl.searchParams.set(
      'fields',
      'campaign_id,campaign_name,spend,impressions,clicks,ctr,cpc,cpm,reach,frequency,actions,action_values'
    );

    insightsUrl.searchParams.set('level', 'campaign');
    insightsUrl.searchParams.set(
      'date_preset',
      opts.datePreset || 'maximum'
    );

    insightsUrl.searchParams.set('limit', '500');
    insightsUrl.searchParams.set('access_token', creds.token);

    const insightsData = await metaRequest(insightsUrl);

    // 3. Print safe debugging information.
    console.log(
      'Meta campaigns received:',
      campaignData.data?.length || 0
    );

    console.log(
      'Meta insights received:',
      insightsData.data?.length || 0
    );

    console.log(
      'Meta Insights sample:',
      JSON.stringify(insightsData.data?.[0] || null, null, 2)
    );

    // 4. Match performance data with campaign IDs.
    const insightsMap = new Map();

    for (const insight of insightsData.data || []) {
      insightsMap.set(String(insight.campaign_id), insight);
    }

    const campaigns = (campaignData.data || []).map((campaign) => {
      return mapCampaign(
        campaign,
        insightsMap.get(String(campaign.id)) || {}
      );
    });

    return campaigns;
  } catch (error) {
    console.error('Meta Ads campaign fetch failed:', error.message);
    throw error;
  }
}

export async function getMetaAdsInsights(opts = {}) {
  const creds = await getCredentials(opts.userId);

  if (!creds) {
    throw new Error('Meta Ads account or access token not found');
  }

  try {
    const url = new URL(
      `${API_BASE}/${creds.accountId}/insights`
    );

    url.searchParams.set(
      'fields',
      'campaign_id,campaign_name,spend,impressions,clicks,ctr,cpc,cpm,reach,frequency,actions,action_values'
    );

    url.searchParams.set('level', 'campaign');

    url.searchParams.set(
      'date_preset',
      opts.datePreset || 'maximum'
    );

    url.searchParams.set('access_token', creds.token);
    url.searchParams.set('limit', '500');

    const data = await metaRequest(url);

    console.log(
      'Meta standalone insights received:',
      data.data?.length || 0
    );

    return data.data || [];
  } catch (error) {
    console.error('Meta Ads insights failed:', error.message);
    throw error;
  }
}
