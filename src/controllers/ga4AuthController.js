
import ConnectedAccount from '../models/ConnectedAccount.js';
import {
  signOAuthState,
  verifyOAuthState,
} from '../services/oauthState.js';
import {
  fetchGA4Properties,
  getGA4Summary,
} from '../services/ga4Service.js';

const SCOPE = 'https://www.googleapis.com/auth/analytics.readonly';

function getBackendUrl(req) {
  const proto = req.headers['x-forwarded-proto'] || req.protocol;
  const host = req.headers['x-forwarded-host'] || req.get('host');

  return process.env.BACKEND_URL || `${proto}://${host}`;
}

function getRedirectUri(req) {
  return `${getBackendUrl(req)}/api/integrations/ga4/callback`;
}

function getClientUrl() {
  return process.env.CLIENT_URL || 'http://localhost:5173';
}

function ga4Page(error) {
  return `${getClientUrl()}/app/ga4?error=${error}`;
}

export async function ga4Connect(req, res) {
  try {
    const clientId = process.env.GOOGLE_CLIENT_ID;

    if (!clientId) {
      return res.status(500).json({
        message: 'Google client ID not configured',
      });
    }

    const state = signOAuthState(
      req.user._id.toString(),
      'ga4'
    );

    const authUrl = new URL(
      'https://accounts.google.com/o/oauth2/v2/auth'
    );

    authUrl.searchParams.set('client_id', clientId);
    authUrl.searchParams.set('redirect_uri', getRedirectUri(req));
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('scope', SCOPE);
    authUrl.searchParams.set('access_type', 'offline');
    authUrl.searchParams.set('prompt', 'consent');
    authUrl.searchParams.set('state', state);

    return res.json({
      authUrl: authUrl.toString(),
    });
  } catch (err) {
    console.error('GA4 connect error:', err);

    return res.status(500).json({
      message: 'Failed to start Google Analytics connection',
    });
  }
}

export async function ga4Callback(req, res) {
  const { code, state, error } = req.query;
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  const clientUrl = getClientUrl();

  if (error) {
    return res.redirect(ga4Page('access_denied'));
  }

  if (!code || !state) {
    return res.redirect(ga4Page('no_code'));
  }

  if (!clientId || !clientSecret) {
    console.error('GA4 OAuth credentials are missing');
    return res.redirect(ga4Page('config_error'));
  }

  const userId = verifyOAuthState(state, 'ga4');

  if (!userId) {
    return res.redirect(ga4Page('invalid_state'));
  }

  try {
    // Exchange Google authorization code for tokens.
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
          redirect_uri: getRedirectUri(req),
          grant_type: 'authorization_code',
        }),
      }
    );

    const tokens = await tokenRes.json();

    if (!tokenRes.ok || !tokens.access_token) {
      console.error('GA4 token exchange failed:', tokens.error);
      return res.redirect(ga4Page('token_failed'));
    }

    // Find Analytics properties available to this Google account.
    const properties = await fetchGA4Properties(
      tokens.access_token
    );

    const configuredPropertyId =
      process.env.GA4_PROPERTY_ID?.trim();

    if (!configuredPropertyId) {
      console.error('GA4_PROPERTY_ID is missing in backend .env');
      return res.redirect(ga4Page('missing_property_id'));
    }

    // Accept either 123456789 or properties/123456789.
    const normalizedPropertyId = configuredPropertyId.replace(
      /^properties\//,
      ''
    );

    const selectedProperty = properties.find((property) => {
      const availableId = property.propertyId.replace(
        /^properties\//,
        ''
      );

      return availableId === normalizedPropertyId;
    });

    if (!selectedProperty) {
      console.error(
        'Configured GA4 property was not found or is not accessible.'
      );

      return res.redirect(ga4Page('property_not_found'));
    }

    // Preserve the old refresh token if Google does not return a new one.
    const existingAccount = await ConnectedAccount.findOne({
      userId,
      platform: 'ga4',
    });

    const refreshToken =
      tokens.refresh_token ||
      existingAccount?.refreshToken;

    const tokenExpiresAt = new Date(
      Date.now() + (tokens.expires_in || 3600) * 1000
    );

    await ConnectedAccount.findOneAndUpdate(
      { userId, platform: 'ga4' },
      {
        userId,
        platform: 'ga4',
        status: 'connected',
        accountName: selectedProperty.name,
        connectedAt: new Date(),
        accessToken: tokens.access_token,
        ...(refreshToken ? { refreshToken } : {}),
        tokenExpiresAt,
        metadata: {
          propertyId: selectedProperty.propertyId,
          properties,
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

    console.log(
      'Google Analytics connected:',
      selectedProperty.name
    );

    return res.redirect(
      `${clientUrl}/app/ga4?connected=1`
    );
  } catch (err) {
    console.error('GA4 callback error:', err);

    return res.redirect(
      ga4Page('connection_failed')
    );
  }
}

export async function ga4Status(req, res) {
  try {
    const account = await ConnectedAccount.findOne({
      userId: req.user._id,
      platform: 'ga4',
    });

    return res.json({
      connected: account?.status === 'connected',
      accountName: account?.accountName || null,
      connectedAt: account?.connectedAt || null,
      propertyId: account?.metadata?.propertyId || null,
    });
  } catch (err) {
    console.error('GA4 status error:', err);

    return res.status(500).json({
      message: 'Failed to check Google Analytics connection',
    });
  }
}

// Fetch GA4 summary for the selected date range.
export async function ga4Summary(req, res) {
  try {
    const allowedDays = [7, 15, 30, 45, 90, 180, 365];

    const requestedDays = Number(req.query.days) || 7;

    const days = allowedDays.includes(requestedDays)
      ? requestedDays
      : 7;

    const summary = await getGA4Summary(
      req.user._id,
      days
    );

    if (!summary) {
      return res.json({
        available: false,
        message: 'Google Analytics data is not available',
      });
    }

    return res.json({
      available: true,
      ...summary,
    });
  } catch (err) {
    console.error('GA4 summary error:', err);

    return res.status(500).json({
      available: false,
      message: 'Failed to fetch Google Analytics report',
    });
  }
}

export async function ga4Disconnect(req, res) {
  try {
    await ConnectedAccount.findOneAndUpdate(
      {
        userId: req.user._id,
        platform: 'ga4',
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
    console.error('GA4 disconnect error:', err);

    return res.status(500).json({
      message: 'Failed to disconnect Google Analytics',
    });
  }
}
