
import { google } from 'googleapis';
import ConnectedAccount from '../models/ConnectedAccount.js';

import {
  signOAuthState,
  verifyOAuthState,
} from '../services/oauthState.js';

import {
  getMerchantCenterProducts,
  registerMerchantCenterProject,
} from '../services/merchantCenterService.js';

const SCOPES = [
  'https://www.googleapis.com/auth/content',
];

const PLATFORM = 'merchant-center';

function getBackendUrl(req) {
  return (
    process.env.BACKEND_URL ||
    `${req.protocol}://${req.get('host')}`
  ).replace(/\/$/, '');
}

function getClientUrl() {
  return (
    process.env.CLIENT_URL ||
    'http://localhost:5173'
  ).replace(/\/$/, '');
}

function getUserId(req) {
  return req.user?.id || req.user?._id;
}

function getOAuthClient(redirectUri) {
  if (
    !process.env.GOOGLE_CLIENT_ID ||
    !process.env.GOOGLE_CLIENT_SECRET
  ) {
    throw new Error(
      'Google OAuth credentials are missing from backend .env'
    );
  }

  return new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    redirectUri
  );
}

// Start Google OAuth
export const merchantCenterConnect = async (req, res) => {
  try {
    const userId = getUserId(req);

    if (!userId) {
      return res.status(401).json({
        message: 'User authentication required',
      });
    }

    const redirectUri =
      `${getBackendUrl(req)}/api/integrations/merchant-center/callback`;

    const oauth2Client = getOAuthClient(redirectUri);

    // Correct OAuth state format
    const state = signOAuthState(
      String(userId),
      PLATFORM
    );

    const authUrl = oauth2Client.generateAuthUrl({
      access_type: 'offline',
      prompt: 'select_account consent',
      scope: SCOPES,
      state,
    });

    return res.json({ authUrl });
  } catch (error) {
    console.error('Merchant Center connect error:', error);

    return res.status(500).json({
      message:
        error.message ||
        'Could not start Merchant Center connection',
    });
  }
};

// Google OAuth callback
export const merchantCenterCallback = async (req, res) => {
  try {
    const { code, state, error } = req.query;

    if (error) {
      return res.redirect(
        `${getClientUrl()}/app/merchant-center?error=${encodeURIComponent(error)}`
      );
    }

    if (!code || !state) {
      return res.redirect(
        `${getClientUrl()}/app/merchant-center?error=missing_oauth_parameters`
      );
    }

    // Correct OAuth state verification
    const userId = verifyOAuthState(
      String(state),
      PLATFORM
    );

    if (!userId) {
      return res.redirect(
        `${getClientUrl()}/app/merchant-center?error=invalid_oauth_state`
      );
    }

    const redirectUri =
      `${getBackendUrl(req)}/api/integrations/merchant-center/callback`;

    const oauth2Client = getOAuthClient(redirectUri);

    const { tokens } = await oauth2Client.getToken(
      String(code)
    );

    if (!tokens.access_token) {
      throw new Error(
        'Google did not return an access token'
      );
    }

    const existingAccount = await ConnectedAccount.findOne({
      userId,
      platform: PLATFORM,
    });

    const refreshToken =
      tokens.refresh_token ||
      existingAccount?.refreshToken;

    if (!refreshToken) {
      throw new Error(
        'Google did not provide a refresh token. Disconnect the app from your Google Account permissions and reconnect.'
      );
    }

    const accountId = String(
      process.env.MERCHANT_CENTER_ACCOUNT_ID || ''
    ).replace(/-/g, '');

    // Save account and tokens
    await ConnectedAccount.findOneAndUpdate(
      {
        userId,
        platform: PLATFORM,
      },
      {
        $set: {
          userId,
          platform: PLATFORM,
          accessToken: tokens.access_token,
          refreshToken,

          // Match the field used by merchantCenterService.js
          tokenExpiresAt: tokens.expiry_date
            ? new Date(tokens.expiry_date)
            : new Date(
                Date.now() +
                (tokens.expires_in || 3600) * 1000
              ),

          status: 'connected',

          metadata: {
            accountId,
            scope: SCOPES[0],
            tokenType: tokens.token_type,
          },
        },
      },
      {
        upsert: true,
        new: true,
        setDefaultsOnInsert: true,
      }
    );

    console.log(
      'Google Merchant Center connected successfully'
    );

    return res.redirect(
      `${getClientUrl()}/app/merchant-center?connected=1`
    );
  } catch (error) {
    console.error(
      'Merchant Center callback error:',
      error.response?.data || error
    );

    return res.redirect(
      `${getClientUrl()}/app/merchant-center?error=${encodeURIComponent(
        error.message || 'merchant_center_connection_failed'
      )}`
    );
  }
};

// Check connection status
export const merchantCenterStatus = async (req, res) => {
  try {
    const account = await ConnectedAccount.findOne({
      userId: getUserId(req),
      platform: PLATFORM,
      status: 'connected',
    });

    return res.json({
      connected: Boolean(account),
      accountId: account?.metadata?.accountId || '',
      connectedAt: account?.updatedAt || null,
    });
  } catch (error) {
    console.error(
      'Merchant Center status error:',
      error
    );

    return res.status(500).json({
      message: 'Could not check Merchant Center status',
    });
  }
};

// Register Google Cloud project
export const merchantCenterRegister = async (req, res) => {
  try {
    const account = await ConnectedAccount.findOne({
      userId: getUserId(req),
      platform: PLATFORM,
      status: 'connected',
    });

    if (!account) {
      return res.status(400).json({
        message: 'Connect Google Merchant Center first',
      });
    }

    const accountId = String(
      account.metadata?.accountId ||
      process.env.MERCHANT_CENTER_ACCOUNT_ID ||
      ''
    ).replace(/-/g, '');

    if (!accountId) {
      return res.status(400).json({
        message:
          'Set MERCHANT_CENTER_ACCOUNT_ID in backend .env',
      });
    }

    const result = await registerMerchantCenterProject(
      account,
      accountId,
      process.env.MERCHANT_CENTER_DEVELOPER_EMAIL
    );

    return res.json({
      success: true,
      message:
        'Google Cloud project registered with Merchant Center',
      registration: result,
    });
  } catch (error) {
    console.error(
      'Merchant Center registration error:',
      error.response?.data || error
    );

    return res.status(500).json({
      message:
        error.response?.data?.error?.message ||
        error.message ||
        'Merchant Center registration failed',
    });
  }
};

// Get products
export const merchantCenterProducts = async (req, res) => {
  try {
    const account = await ConnectedAccount.findOne({
      userId: getUserId(req),
      platform: PLATFORM,
      status: 'connected',
    });

    if (!account) {
      return res.status(400).json({
        message: 'Google Merchant Center is not connected',
      });
    }

    const products = await getMerchantCenterProducts(account);

    return res.json({
      success: true,
      count: products.length,
      products,
    });
  } catch (error) {
    console.error(
      'Merchant Center products error:',
      error.response?.data || error
    );

    return res.status(500).json({
      message:
        error.response?.data?.error?.message ||
        error.message ||
        'Could not fetch Merchant Center products',
    });
  }
};

// Disconnect
export const merchantCenterDisconnect = async (req, res) => {
  try {
    await ConnectedAccount.findOneAndUpdate(
      {
        userId: getUserId(req),
        platform: PLATFORM,
      },
      {
        $set: {
          status: 'disconnected',
          accessToken: null,
          refreshToken: null,
          tokenExpiresAt: null,
        },
      }
    );

    return res.json({
      success: true,
      message: 'Google Merchant Center disconnected',
    });
  } catch (error) {
    console.error(
      'Merchant Center disconnect error:',
      error
    );

    return res.status(500).json({
      message: 'Could not disconnect Merchant Center',
    });
  }
};
