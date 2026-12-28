
import { getGoogleAdsCampaigns } from '../services/googleAdsService.js';
import { getMetaAdsCampaigns } from '../services/metaAdsService.js';
import {
  getShopifyProducts,
  getShopifyOrders,
} from '../services/shopifyService.js';

import Campaign from '../models/Campaign.js';

// Save campaigns using externalId instead of MongoDB _id.
async function saveCampaigns(userId, campaigns) {
  let count = 0;

  for (const campaign of campaigns || []) {
    const externalId = String(
      campaign.externalId ?? campaign._id ?? ''
    );

    if (!externalId) continue;

    // Do not save external campaign IDs as MongoDB _id.
    const { _id, ...campaignData } = campaign;

    await Campaign.findOneAndUpdate(
      {
        userId,
        platform: campaign.platform,
        externalId,
      },
      {
        $set: {
          ...campaignData,
          userId,
          platform: campaign.platform,
          externalId,
        },
      },
      {
        upsert: true,
        new: true,
        setDefaultsOnInsert: true,
      }
    );

    count++;
  }

  return count;
}

// Sync Google Ads campaigns.
export async function syncGoogleAds(req, res) {
  try {
    const userId = req.user._id;

    const campaigns = await getGoogleAdsCampaigns({
      userId: userId.toString(),
    });

    if (!campaigns) {
      return res.json({
        synced: false,
        message: 'Google Ads not configured or connection failed',
      });
    }

    const count = await saveCampaigns(userId, campaigns);

    return res.json({
      synced: true,
      count,
    });
  } catch (error) {
    console.error('Google Ads sync error:', error.message);

    return res.status(500).json({
      synced: false,
      message: 'Google Ads sync failed',
    });
  }
}

// Sync Meta Ads campaigns using lifetime reporting data.
export async function syncMetaAds(req, res) {
  try {
    const userId = req.user._id;

    const campaigns = await getMetaAdsCampaigns({
      userId: userId.toString(),
      datePreset: 'maximum',
    });

    if (!campaigns) {
      return res.json({
        synced: false,
        message: 'Meta Ads not configured or connection failed',
      });
    }

    const count = await saveCampaigns(userId, campaigns);

    console.log('Meta Ads campaigns saved:', count);

    return res.json({
      synced: true,
      count,
    });
  } catch (error) {
    console.error('Meta Ads sync error:', error.message);

    return res.status(500).json({
      synced: false,
      message: 'Meta Ads sync failed',
    });
  }
}

// Sync Shopify products and orders.
export async function syncShopify(req, res) {
  try {
    const userId = req.user._id.toString();

    const [products, orders] = await Promise.all([
      getShopifyProducts({ userId }),
      getShopifyOrders({ userId }),
    ]);

    if (!products && !orders) {
      return res.json({
        synced: false,
        message: 'Shopify not configured or connection failed',
      });
    }

    return res.json({
      synced: true,
      products: products?.length || 0,
      revenue: orders?.totalRevenue || 0,
      orders: orders?.totalOrders || 0,
    });
  } catch (error) {
    console.error('Shopify sync error:', error.message);

    return res.status(500).json({
      synced: false,
      message: 'Shopify sync failed',
    });
  }
}

// Sync all advertising platforms.
export async function syncAll(req, res) {
  try {
    const userId = req.user._id;

    const [googleCampaigns, metaCampaigns] = await Promise.all([
      getGoogleAdsCampaigns({
        userId: userId.toString(),
      }),

      getMetaAdsCampaigns({
        userId: userId.toString(),
        datePreset: 'maximum',
      }),
    ]);

    let syncedCount = 0;

    if (googleCampaigns) {
      syncedCount += await saveCampaigns(
        userId,
        googleCampaigns
      );
    }

    if (metaCampaigns) {
      syncedCount += await saveCampaigns(
        userId,
        metaCampaigns
      );
    }

    return res.json({
      synced: true,
      count: syncedCount,
    });
  } catch (error) {
    console.error('Full sync error:', error.message);

    return res.status(500).json({
      synced: false,
      message: 'Campaign sync failed',
    });
  }
}
