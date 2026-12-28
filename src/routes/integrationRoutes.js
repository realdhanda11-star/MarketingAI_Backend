
import { Router } from 'express';
import { protect } from '../middleware/auth.js';

import {
  syncGoogleAds,
  syncMetaAds,
  syncShopify,
  syncAll,
} from '../controllers/integrationController.js';

import {
  googleAdsConnect,
  googleAdsCallback,
  googleAdsStatus,
  googleAdsDisconnect,
} from '../controllers/googleAdsAuthController.js';

import {
  metaAdsConnect,
  metaAdsCallback,
  metaAdsStatus,
  metaAdsDisconnect,
} from '../controllers/metaAdsAuthController.js';

import {
  shopifyConnect,
  shopifyCallback,
  shopifyStatus,
  shopifyDisconnect,
} from '../controllers/shopifyController.js';

import {
  ga4Connect,
  ga4Callback,
  ga4Status,
  ga4Disconnect,
  ga4Summary,
} from '../controllers/ga4AuthController.js';

import {
  merchantCenterConnect,
  merchantCenterCallback,
  merchantCenterStatus,
  merchantCenterDisconnect,
  merchantCenterProducts,
  merchantCenterRegister,
} from '../controllers/merchantCenterAuthController.js';

import {
  gtmConnect,
  gtmCallback,
  gtmStatus,
  gtmDisconnect,
  gtmAccounts,
} from '../controllers/gtmAuthController.js';

const router = Router();

// Google Ads
router.get('/google-ads/connect', protect, googleAdsConnect);
router.get('/google-ads/callback', googleAdsCallback);
router.get('/google-ads/status', protect, googleAdsStatus);
router.post('/google-ads/disconnect', protect, googleAdsDisconnect);

// Meta Ads
router.get('/meta-ads/connect', protect, metaAdsConnect);
router.get('/meta-ads/callback', metaAdsCallback);
router.get('/meta-ads/status', protect, metaAdsStatus);
router.post('/meta-ads/disconnect', protect, metaAdsDisconnect);

// Shopify
router.post('/shopify/connect', protect, shopifyConnect);
router.get('/shopify/callback', shopifyCallback);
router.get('/shopify/status', protect, shopifyStatus);
router.post('/shopify/disconnect', protect, shopifyDisconnect);

// Google Analytics 4
router.get('/ga4/connect', protect, ga4Connect);
router.get('/ga4/callback', ga4Callback);
router.get('/ga4/status', protect, ga4Status);
router.post('/ga4/disconnect', protect, ga4Disconnect);
router.get('/ga4/summary', protect, ga4Summary);

// Google Merchant Center
router.get('/merchant-center/connect', protect, merchantCenterConnect);
router.get('/merchant-center/callback', merchantCenterCallback);
router.get('/merchant-center/status', protect, merchantCenterStatus);
router.post('/merchant-center/register', protect, merchantCenterRegister);
router.post('/merchant-center/disconnect', protect, merchantCenterDisconnect);
router.get('/merchant-center/products', protect, merchantCenterProducts);

// Google Tag Manager
router.get('/gtm/connect', protect, gtmConnect);
router.get('/gtm/callback', gtmCallback);
router.get('/gtm/status', protect, gtmStatus);
router.post('/gtm/disconnect', protect, gtmDisconnect);
router.get('/gtm/accounts', protect, gtmAccounts);

// Synchronization
router.post('/sync/google-ads', protect, syncGoogleAds);
router.post('/sync/meta-ads', protect, syncMetaAds);
router.post('/sync/shopify', protect, syncShopify);
router.post('/sync/all', protect, syncAll);

export default router;
