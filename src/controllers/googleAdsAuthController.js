
import ConnectedAccount from '../models/ConnectedAccount.js';
import { getGoogleAdsCampaigns } from '../services/googleAdsService.js';
import { signOAuthState, verifyOAuthState } from '../services/oauthState.js';
import Campaign from '../models/Campaign.js';

const SCOPES = [
  'https://www.googleapis.com/auth/adwords',
  'https://www.googleapis.com/auth/userinfo.email',
];

function getBackendUrl(req) {
  const proto = req.headers['x-forwarded-proto'] || req.protocol;
  const host = req.headers['x-forwarded-host'] || req.get('host');

  return process.env.BACKEND_URL || `${proto}://${host}`;
}

function getRedirectUri(req) {
  return `${getBackendUrl(req)}/api/integrations/google-ads/callback`;
}

export async function googleAdsConnect(req, res) {
  try {
    const clientId =
      process.env.GOOGLE_CLIENT_ID ||
      process.env.GOOGLE_ADS_CLIENT_ID;

    if (!clientId) {
      return res.status(500).json({
        message: 'Google client ID not configured',
      });
    }

    const state = signOAuthState(
      req.user._id.toString(),
      'google-ads'
    );

    const redirectUri = getRedirectUri(req);

    const authUrl = new URL(
      'https://accounts.google.com/o/oauth2/v2/auth'
    );

    authUrl.searchParams.set('client_id', clientId);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('scope', SCOPES.join(' '));
    authUrl.searchParams.set('access_type', 'offline');
    authUrl.searchParams.set('prompt', 'consent');
    authUrl.searchParams.set('state', state);

    return res.json({
      authUrl: authUrl.toString(),
    });
  } catch (err) {
    console.error('Google Ads connect error:', err);

    return res.status(500).json({
      message: 'Failed to start Google Ads connection',
    });
  }
}

export async function googleAdsCallback(req, res) {
  const { code, state, error } = req.query;

  const clientId =
    process.env.GOOGLE_CLIENT_ID ||
    process.env.GOOGLE_ADS_CLIENT_ID;

  const clientSecret =
    process.env.GOOGLE_CLIENT_SECRET ||
    process.env.GOOGLE_ADS_CLIENT_SECRET;

  const clientUrl = process.env.CLIENT_URL || '';

  if (error) {
    return res.redirect(
      `${clientUrl}/app/google-ads?error=access_denied`
    );
  }

  if (!code || !state) {
    return res.redirect(
      `${clientUrl}/app/google-ads?error=no_code`
    );
  }

  if (!clientId || !clientSecret) {
    console.error('Google OAuth credentials are missing');

    return res.redirect(
      `${clientUrl}/app/google-ads?error=config_error`
    );
  }

  const userId = verifyOAuthState(state, 'google-ads');

  if (!userId) {
    return res.redirect(
      `${clientUrl}/app/google-ads?error=invalid_state`
    );
  }

  const redirectUri = getRedirectUri(req);

  let tokens;

  try {
    const tokenRes = await fetch(
      'https://oauth2.googleapis.com/token',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          code,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
        }),
      }
    );

    tokens = await tokenRes.json();

    if (!tokenRes.ok || !tokens.access_token) {
      console.error('Google token error:', tokens);

      return res.redirect(
        `${clientUrl}/app/google-ads?error=token_failed`
      );
    }
  } catch (err) {
    console.error('Google token exchange failed:', err);

    return res.redirect(
      `${clientUrl}/app/google-ads?error=token_failed`
    );
  }

  try {
    const existingAccount = await ConnectedAccount.findOne({
      userId,
      platform: 'google-ads',
    });

    const refreshToken =
      tokens.refresh_token ||
      existingAccount?.refreshToken ||
      undefined;

    const expiresIn = tokens.expires_in || 3600;

    const tokenExpiresAt = new Date(
      Date.now() + expiresIn * 1000
    );

    await ConnectedAccount.findOneAndUpdate(
      { userId, platform: 'google-ads' },
      {
        userId,
        platform: 'google-ads',
        status: 'connected',
        accountName: 'Google Ads',
        connectedAt: new Date(),
        accessToken: tokens.access_token,
        ...(refreshToken ? { refreshToken } : {}),
        tokenExpiresAt,
        metadata: {
          scope: tokens.scope,
          tokenType: tokens.token_type,
        },
      },
      {
        upsert: true,
        new: true,
        setDefaultsOnInsert: true,
      }
    );

    try {
      const campaigns = await getGoogleAdsCampaigns({ userId });

      if (campaigns && Array.isArray(campaigns)) {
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
    } catch (campaignError) {
      console.error(
        'Google Ads campaign sync error:',
        campaignError
      );
    }

    return res.redirect(
      `${clientUrl}/app/google-ads?connected=1`
    );
  } catch (err) {
    console.error('Google Ads callback error:', err);

    return res.redirect(
      `${clientUrl}/app/google-ads?error=connection_failed`
    );
  }
}

export async function googleAdsStatus(req, res) {
  try {
    const account = await ConnectedAccount.findOne({
      userId: req.user._id,
      platform: 'google-ads',
    });

    return res.json({
      connected: account?.status === 'connected',
      accountName: account?.accountName || null,
      connectedAt: account?.connectedAt || null,
    });
  } catch (err) {
    console.error('Google Ads status error:', err);

    return res.status(500).json({
      message: 'Failed to check Google Ads connection',
    });
  }
}

export async function googleAdsDisconnect(req, res) {
  try {
    await ConnectedAccount.findOneAndUpdate(
      {
        userId: req.user._id,
        platform: 'google-ads',
      },
      {
        status: 'disconnected',
        connectedAt: null,
        accessToken: null,
        refreshToken: null,
        tokenExpiresAt: null,
      },
      { new: true }
    );

    return res.json({
      connected: false,
    });
  } catch (err) {
    console.error('Google Ads disconnect error:', err);

    return res.status(500).json({
      message: 'Failed to disconnect Google Ads',
    });
  }
}
