
import Campaign from '../models/Campaign.js';

import {
  getGoogleAdsCampaigns,
  getGoogleAdsKeywords,
} from '../services/googleAdsService.js';

import {
  getMetaAdsCampaigns,
} from '../services/metaAdsService.js';

// Safely fetch data so one failed integration doesn't crash the API.
async function safelyFetch(fetchFunction, userId, platform) {
  try {
    return await fetchFunction({ userId });
  } catch (error) {
    console.error(`${platform} fetch failed:`, error.message);
    return null;
  }
}

export async function getCampaigns(req, res) {
  try {
    const { platform } = req.query;
    const userId = req.user._id.toString();

    const filter = { userId: req.user._id };

    if (platform) {
      filter.platform = platform;
    }

    const dbCampaigns = await Campaign.find(filter)
      .sort({ spend: -1 })
      .lean();

    let liveData = null;

    if (platform === 'google-ads') {
      liveData = await safelyFetch(
        getGoogleAdsCampaigns,
        userId,
        'Google Ads'
      );
    } else if (platform === 'meta-ads') {
      liveData = await safelyFetch(
        getMetaAdsCampaigns,
        userId,
        'Meta Ads'
      );
    }

    if (Array.isArray(liveData) && liveData.length > 0) {
      return res.json(liveData);
    }

    // Use saved campaigns if the live API fails.
    return res.json(dbCampaigns);

  } catch (error) {
    console.error('Get campaigns error:', error);

    return res.status(500).json({
      message: 'Failed to fetch campaigns.',
    });
  }
}

export async function getCampaignKeywords(req, res) {
  try {
    const { platform } = req.query;
    const userId = req.user._id.toString();

    const filter = { userId: req.user._id };

    if (platform) {
      filter.platform = platform;
    }

    const dbCampaigns = await Campaign.find(filter).lean();

    let liveKeywords = null;

    if (platform === 'google-ads') {
      liveKeywords = await safelyFetch(
        getGoogleAdsKeywords,
        userId,
        'Google Ads keywords'
      );
    }

    if (Array.isArray(liveKeywords) && liveKeywords.length > 0) {
      return res.json(liveKeywords);
    }

    const keywords = dbCampaigns.flatMap(
      campaign => campaign.keywords || []
    );

    return res.json(keywords);

  } catch (error) {
    console.error('Get campaign keywords error:', error);

    return res.status(500).json({
      message: 'Failed to fetch campaign keywords.',
    });
  }
}
