
import ConnectedAccount from '../models/ConnectedAccount.js';
import { getMetaAdsCampaigns } from '../services/metaAdsService.js';
import { signOAuthState, verifyOAuthState } from '../services/oauthState.js';
import Campaign from '../models/Campaign.js';

const SCOPES = [
  'ads_management',
  'ads_read',
  'business_management',
];

const GRAPH_VERSION = 'v20.0';

function getBackendUrl(req) {
  const proto = req.headers['x-forwarded-proto'] || req.protocol;
  const host = req.headers['x-forwarded-host'] || req.get('host');

  return process.env.BACKEND_URL || `${proto}://${host}`;
}

function getRedirectUri(req) {
  return `${getBackendUrl(req)}/api/integrations/meta-ads/callback`;
}

export async function metaAdsConnect(req, res) {
  const appId = process.env.META_APP_ID;

  if (!appId) {
    return res.status(500).json({
      message: 'Meta App ID not configured',
    });
  }

  const state = signOAuthState(
    req.user._id.toString(),
    'meta-ads'
  );

  const authUrl = new URL(
    `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth`
  );

  authUrl.searchParams.set('client_id', appId);
  authUrl.searchParams.set('redirect_uri', getRedirectUri(req));
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('scope', SCOPES.join(','));
  authUrl.searchParams.set('state', state);

  return res.json({
    authUrl: authUrl.toString(),
  });
}

export async function metaAdsCallback(req, res) {
  const { code, state, error } = req.query;

  const appId = process.env.META_APP_ID;
  const appSecret = process.env.META_APP_SECRET;
  const clientUrl = process.env.CLIENT_URL || '';

  if (error) {
    return res.redirect(
      `${clientUrl}/app/meta-ads?error=access_denied`
    );
  }

  if (!code || !state) {
    return res.redirect(
      `${clientUrl}/app/meta-ads?error=no_code`
    );
  }

  if (!appId || !appSecret) {
    return res.redirect(
      `${clientUrl}/app/meta-ads?error=missing_config`
    );
  }

  // Verify OAuth state before exchanging the authorization code.
  const userId = verifyOAuthState(state, 'meta-ads');

  if (!userId) {
    return res.redirect(
      `${clientUrl}/app/meta-ads?error=invalid_state`
    );
  }

  let tokenData;

  try {
    const tokenUrl = new URL(
      `https://graph.facebook.com/${GRAPH_VERSION}/oauth/access_token`
    );

    tokenUrl.searchParams.set('client_id', appId);
    tokenUrl.searchParams.set('client_secret', appSecret);
    tokenUrl.searchParams.set('redirect_uri', getRedirectUri(req));
    tokenUrl.searchParams.set('code', code);

    const tokenRes = await fetch(tokenUrl);
    tokenData = await tokenRes.json();

    if (!tokenRes.ok || !tokenData.access_token) {
      console.error('Meta token exchange failed:', tokenData);
      throw new Error('Meta did not return an access token');
    }
  } catch (err) {
    console.error('Meta OAuth token error:', err.message);

    return res.redirect(
      `${clientUrl}/app/meta-ads?error=token_failed`
    );
  }

  // FIX: Define accessToken from the returned token data.
  const accessToken = tokenData.access_token;

  const expiresAt = tokenData.expires_in
    ? new Date(Date.now() + tokenData.expires_in * 1000)
    : null;

  let accountName = 'Meta Ads';
  let adAccountId = process.env.META_AD_ACCOUNT_ID || '';

  // Get Facebook user details.
  try {
    const meUrl = new URL(
      `https://graph.facebook.com/${GRAPH_VERSION}/me`
    );

    meUrl.searchParams.set('fields', 'id,name');
    meUrl.searchParams.set('access_token', accessToken);

    const meRes = await fetch(meUrl);
    const meData = await meRes.json();

    if (meData.name) {
      accountName = meData.name;
    }

    if (!meRes.ok) {
      console.error('Meta user lookup failed:', meData);
    }
  } catch (err) {
    console.error('Meta user lookup error:', err.message);
  }

  // Find the user's first available ad account if none is configured.
  if (!adAccountId) {
    try {
      const adAccountsUrl = new URL(
        `https://graph.facebook.com/${GRAPH_VERSION}/me/adaccounts`
      );

      adAccountsUrl.searchParams.set('fields', 'account_id,name');
      adAccountsUrl.searchParams.set('limit', '5');
      adAccountsUrl.searchParams.set('access_token', accessToken);

      const adAcctRes = await fetch(adAccountsUrl);
      const adAcctData = await adAcctRes.json();

      if (!adAcctRes.ok) {
        console.error('Meta ad account lookup failed:', adAcctData);
      }

      const firstAcct = adAcctData.data?.[0];

      if (firstAcct) {
        adAccountId = `act_${firstAcct.account_id}`;

        if (firstAcct.name) {
          accountName = firstAcct.name;
        }
      }
    } catch (err) {
      console.error('Meta ad account lookup error:', err.message);
    }
  }

  try {
    await ConnectedAccount.findOneAndUpdate(
      {
        userId,
        platform: 'meta-ads',
      },
      {
        userId,
        platform: 'meta-ads',
        status: 'connected',
        accountName,
        connectedAt: new Date(),
        accessToken,
        tokenExpiresAt: expiresAt,
        metadata: {
          adAccountId,
        },
      },
      {
        upsert: true,
        new: true,
        setDefaultsOnInsert: true,
      }
    );
  } catch (err) {
    console.error('Meta account save error:', err.message);

    return res.redirect(
      `${clientUrl}/app/meta-ads?error=save_failed`
    );
  }

  // Fetch campaigns after saving the connected account.
  try {
    const campaigns = await getMetaAdsCampaigns({ userId });

    if (campaigns) {
      for (const campaign of campaigns) {
        await Campaign.findOneAndUpdate(
          {
            userId,
            _id: campaign._id,
          },
          {
            ...campaign,
            userId,
          },
          {
            upsert: true,
            new: true,
            setDefaultsOnInsert: true,
          }
        );
      }
    }
  } catch (err) {
    console.error('Meta campaign fetch error:', err.message);
  }

  return res.redirect(
    `${clientUrl}/app/meta-ads?connected=1`
  );
}

export async function metaAdsStatus(req, res) {
  const account = await ConnectedAccount.findOne({
    userId: req.user._id,
    platform: 'meta-ads',
  });

  return res.json({
    connected: account?.status === 'connected',
    accountName: account?.accountName || null,
    connectedAt: account?.connectedAt || null,
  });
}

export async function metaAdsDisconnect(req, res) {
  await ConnectedAccount.findOneAndUpdate(
    {
      userId: req.user._id,
      platform: 'meta-ads',
    },
    {
      status: 'disconnected',
      connectedAt: null,
      accessToken: null,
      tokenExpiresAt: null,
    },
    {
      new: true,
    }
  );

  return res.json({
    connected: false,
  });
}
