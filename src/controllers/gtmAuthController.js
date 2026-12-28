
import ConnectedAccount from '../models/ConnectedAccount.js';
import {
  signOAuthState,
  verifyOAuthState,
} from '../services/oauthState.js';

const SCOPE = 'https://www.googleapis.com/auth/tagmanager.readonly';

function getBackendUrl(req) {
  const proto = req.headers['x-forwarded-proto'] || req.protocol;
  const host = req.headers['x-forwarded-host'] || req.get('host');

  return process.env.BACKEND_URL || `${proto}://${host}`;
}

function getRedirectUri(req) {
  return `${getBackendUrl(req)}/api/integrations/gtm/callback`;
}

function getClientUrl() {
  return process.env.CLIENT_URL || 'http://localhost:5173';
}

function gtmPage(error) {
  return `${getClientUrl()}/app/gtm?error=${error}`;
}

// Fetch Google Tag Manager accounts
async function fetchGTMAccounts(accessToken) {
  const response = await fetch(
    'https://tagmanager.googleapis.com/tagmanager/v2/accounts',
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    }
  );

  const data = await response.json();

  if (!response.ok) {
    console.error('GTM API error:', data);
    throw new Error(
      data.error?.message || 'Failed to fetch Google Tag Manager accounts'
    );
  }

  return data.account || [];
}

// Refresh the access token when necessary
async function getValidAccessToken(account) {
  const expiresAt = account.tokenExpiresAt
    ? new Date(account.tokenExpiresAt).getTime()
    : 0;

  if (
    account.accessToken &&
    expiresAt > Date.now() + 60000
  ) {
    return account.accessToken;
  }

  if (!account.refreshToken) {
    if (account.accessToken) {
      return account.accessToken;
    }

    throw new Error('Google Tag Manager token is missing');
  }

  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;

  if (!clientId || !clientSecret) {
    throw new Error('Google OAuth credentials are missing');
  }

  const tokenResponse = await fetch(
    'https://oauth2.googleapis.com/token',
    {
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
    }
  );

  const tokens = await tokenResponse.json();

  if (!tokenResponse.ok || !tokens.access_token) {
    console.error('GTM token refresh failed:', tokens);
    throw new Error('Failed to refresh Google Tag Manager token');
  }

  account.accessToken = tokens.access_token;
  account.tokenExpiresAt = new Date(
    Date.now() + (tokens.expires_in || 3600) * 1000
  );

  await account.save();

  return tokens.access_token;
}

// Start Google Tag Manager connection
export async function gtmConnect(req, res) {
  try {
    const clientId = process.env.GOOGLE_CLIENT_ID;

    if (!clientId) {
      return res.status(500).json({
        message: 'Google client ID not configured',
      });
    }

    const state = signOAuthState(
      req.user._id.toString(),
      'gtm'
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
    console.error('GTM connect error:', err);

    return res.status(500).json({
      message: 'Failed to start Google Tag Manager connection',
    });
  }
}

// Google OAuth callback
export async function gtmCallback(req, res) {
  const { code, state, error } = req.query;

  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;

  if (error) {
    return res.redirect(gtmPage('access_denied'));
  }

  if (!code || !state) {
    return res.redirect(gtmPage('no_code'));
  }

  if (!clientId || !clientSecret) {
    console.error('GTM OAuth credentials are missing');
    return res.redirect(gtmPage('config_error'));
  }

  const userId = verifyOAuthState(state, 'gtm');

  if (!userId) {
    return res.redirect(gtmPage('invalid_state'));
  }

  try {
    // Exchange authorization code for Google tokens
    const tokenResponse = await fetch(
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

    const tokens = await tokenResponse.json();

    if (!tokenResponse.ok || !tokens.access_token) {
      console.error('GTM token exchange failed:', tokens);
      return res.redirect(gtmPage('token_failed'));
    }

    // Keep the previous refresh token if Google does not return a new one
    const existingAccount = await ConnectedAccount.findOne({
      userId,
      platform: 'gtm',
    });

    const refreshToken =
      tokens.refresh_token || existingAccount?.refreshToken;

    // Check that the Google account can access GTM
    const accounts = await fetchGTMAccounts(tokens.access_token);

    const accountName =
      accounts[0]?.name || 'Google Tag Manager';

    const tokenExpiresAt = new Date(
      Date.now() + (tokens.expires_in || 3600) * 1000
    );

    await ConnectedAccount.findOneAndUpdate(
      { userId, platform: 'gtm' },
      {
        userId,
        platform: 'gtm',
        status: 'connected',
        accountName,
        connectedAt: new Date(),
        accessToken: tokens.access_token,
        ...(refreshToken ? { refreshToken } : {}),
        tokenExpiresAt,
        metadata: {
          accounts,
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
      'Google Tag Manager connected. Accounts:',
      accounts.length
    );

    return res.redirect(
      `${getClientUrl()}/app/gtm?connected=1`
    );
  } catch (err) {
    console.error('GTM callback error:', err);
    return res.redirect(gtmPage('connection_failed'));
  }
}

// Check connection status
export async function gtmStatus(req, res) {
  try {
    const account = await ConnectedAccount.findOne({
      userId: req.user._id,
      platform: 'gtm',
    });

    return res.json({
      connected: account?.status === 'connected',
      accountName: account?.accountName || null,
      connectedAt: account?.connectedAt || null,
      accountsCount: account?.metadata?.accounts?.length || 0,
    });
  } catch (err) {
    console.error('GTM status error:', err);

    return res.status(500).json({
      message: 'Failed to check Google Tag Manager connection',
    });
  }
}

// Get the connected Google Tag Manager accounts
export async function gtmAccounts(req, res) {
  try {
    const account = await ConnectedAccount.findOne({
      userId: req.user._id,
      platform: 'gtm',
      status: 'connected',
    });

    if (!account) {
      return res.status(404).json({
        connected: false,
        message: 'Google Tag Manager is not connected',
      });
    }

    const accessToken = await getValidAccessToken(account);
    const accounts = await fetchGTMAccounts(accessToken);

    account.metadata = {
      ...(account.metadata || {}),
      accounts,
    };

    await account.save();

    return res.json({
      connected: true,
      accounts,
      count: accounts.length,
    });
  } catch (err) {
    console.error('GTM accounts error:', err);

    return res.status(500).json({
      message: 'Failed to fetch Google Tag Manager accounts',
    });
  }
}

// Disconnect Google Tag Manager
export async function gtmDisconnect(req, res) {
  try {
    await ConnectedAccount.findOneAndUpdate(
      {
        userId: req.user._id,
        platform: 'gtm',
      },
      {
        status: 'disconnected',
        connectedAt: null,
        accessToken: null,
        refreshToken: null,
        tokenExpiresAt: null,
      }
    );

    return res.json({
      connected: false,
    });
  } catch (err) {
    console.error('GTM disconnect error:', err);

    return res.status(500).json({
      message: 'Failed to disconnect Google Tag Manager',
    });
  }
}
