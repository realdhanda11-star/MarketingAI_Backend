
import Campaign from '../models/Campaign.js';
import Alert from '../models/Alert.js';
import ConnectedAccount from '../models/ConnectedAccount.js';

import {
  getGoogleAdsCampaigns,
  getGoogleAdsDailyPerformance,
} from '../services/googleAdsService.js';

import { getMetaAdsCampaigns } from '../services/metaAdsService.js';
import { getShopifyOrders } from '../services/shopifyService.js';
import { getGA4Summary } from '../services/ga4Service.js';
import { getMerchantCenterProducts } from '../services/merchantCenterService.js';
import {
  getGTMAccounts,
} from '../services/gtmService.js';

function number(value) {
  const result = Number(value || 0);
  return Number.isFinite(result) ? result : 0;
}

function getCampaignKey(campaign) {
  return `${campaign.platform}:${campaign.externalId || campaign._id || campaign.name}`;
}

function addUniqueCampaigns(target, campaigns) {
  const existing = new Set(target.map(getCampaignKey));

  for (const campaign of campaigns || []) {
    const key = getCampaignKey(campaign);

    if (!existing.has(key)) {
      target.push(campaign);
      existing.add(key);
    }
  }
}

function summarizeCampaigns(campaigns = []) {
  return campaigns.reduce(
    (total, campaign) => {
      total.spend += number(campaign.spend);
      total.revenue += number(campaign.revenue);
      total.clicks += number(campaign.clicks);
      total.impressions += number(campaign.impressions);
      total.conversions += number(campaign.conversions);
      return total;
    },
    {
      spend: 0,
      revenue: 0,
      clicks: 0,
      impressions: 0,
      conversions: 0,
    }
  );
}

async function safeFetch(label, callback) {
  try {
    return await callback();
  } catch (error) {
    console.error(`${label} dashboard fetch error:`, error.message);
    return null;
  }
}

export async function getDashboard(req, res) {
  try {
    const userId = req.user._id.toString();

    const [
      dbCampaigns,
      googleLive,
      googleDaily,
      metaLive,
      shopify,
      ga4,
      merchantAccount,
      gtmAccount,
    ] = await Promise.all([
      Campaign.find({ userId }).lean(),

      safeFetch('Google Ads', () =>
        getGoogleAdsCampaigns({ userId })
      ),

      safeFetch('Google Ads daily', () =>
        getGoogleAdsDailyPerformance({ userId })
      ),

      safeFetch('Meta Ads', () =>
        getMetaAdsCampaigns({ userId })
      ),

      safeFetch('Shopify', () =>
        getShopifyOrders({ userId })
      ),

      safeFetch('GA4', () =>
        getGA4Summary(userId, 7)
      ),

      ConnectedAccount.findOne({
        userId: req.user._id,
        platform: 'merchant',
        status: 'connected',
      }),

      ConnectedAccount.findOne({
        userId: req.user._id,
        platform: 'gtm',
        status: 'connected',
      }),
    ]);

    const campaigns = dbCampaigns.filter(
      campaign =>
        !['google-ads', 'meta-ads'].includes(campaign.platform)
    );

    addUniqueCampaigns(
      campaigns,
      Array.isArray(googleLive)
        ? googleLive
        : dbCampaigns.filter(c => c.platform === 'google-ads')
    );

    addUniqueCampaigns(
      campaigns,
      Array.isArray(metaLive)
        ? metaLive
        : dbCampaigns.filter(c => c.platform === 'meta-ads')
    );

    const googleCampaigns = campaigns.filter(
      c => c.platform === 'google-ads'
    );

    const metaCampaigns = campaigns.filter(
      c => c.platform === 'meta-ads'
    );

    const google = summarizeCampaigns(googleCampaigns);
    const meta = summarizeCampaigns(metaCampaigns);

    const totalSpend = google.spend + meta.spend;
    const totalAdRevenue = google.revenue + meta.revenue;

    const shopifyRevenue = number(shopify?.totalRevenue);
    const shopifyOrders = number(shopify?.totalOrders);

    // GA4 revenue is kept separate from advertising revenue.
    // This avoids adding potentially overlapping attribution data.
    const ga4Revenue = number(ga4?.totals?.revenue);

    const totalOrders = shopifyOrders;
    const aov = totalOrders > 0
      ? shopifyRevenue / totalOrders
      : 0;

    const alerts = await Alert.find({ userId: req.user._id })
      .sort({ createdAt: -1 })
      .limit(6)
      .lean();

    // Merchant Center products
    const merchant = await safeFetch(
      'Merchant Center',
      async () => {
        if (!merchantAccount) return null;

        const products = await getMerchantCenterProducts(
          merchantAccount
        );

        const availability = {};

        for (const product of products) {
          const status =
            product.productAttributes?.availability ||
            product.availability ||
            'unknown';

          availability[status] = (availability[status] || 0) + 1;
        }

        return {
          totalProducts: products.length,
          availability,
          products: products.slice(0, 10).map(product => ({
            name:
              product.productAttributes?.title ||
              product.title ||
              product.name ||
              'Untitled product',
            offerId: product.offerId || '',
            availability:
              product.productAttributes?.availability ||
              product.availability ||
              'unknown',
            link: product.productAttributes?.link || product.link || '',
          })),
        };
      }
    );

    // GTM accounts
    const gtm = await safeFetch('Google Tag Manager', async () => {
      if (!gtmAccount) return null;

      const accounts = await getGTMAccounts(userId);

      return {
        totalAccounts: accounts?.length || 0,
        accounts: accounts || [],
      };
    });

    const platformBreakdown = {
      'google-ads': google,
      'meta-ads': meta,
    };

    return res.json({
      kpis: {
        spend: Number(totalSpend.toFixed(2)),
        advertisingRevenue: Number(totalAdRevenue.toFixed(2)),
        roas: totalSpend > 0
          ? Number((totalAdRevenue / totalSpend).toFixed(2))
          : 0,
        orders: totalOrders,
        revenue: Number(shopifyRevenue.toFixed(2)),
        aov: Number(aov.toFixed(2)),
      },

      platformBreakdown,

      campaigns,

      performanceTrend: Array.isArray(googleDaily)
        ? googleDaily
        : [],

      googleAds: {
        connected: googleLive !== null,
        campaignCount: googleCampaigns.length,
        ...google,
      },

      metaAds: {
        connected: metaLive !== null,
        campaignCount: metaCampaigns.length,
        ...meta,
      },

      ga4: ga4 || null,

      merchantCenter: merchant,

      gtm,

      shopify: shopify || null,

      alerts: alerts.map(alert => ({
        id: alert._id,
        severity: alert.severity,
        platform: alert.platform,
        title: alert.title,
        description: alert.description,
        isRead: alert.isRead,
      })),
    });
  } catch (error) {
    console.error('Dashboard error:', error);

    return res.status(500).json({
      message: 'Could not load dashboard data',
    });
  }
}
