
import crypto from 'crypto';
import ConnectedAccount from '../models/ConnectedAccount.js';

const DEFAULT_SHOPIFY_REDIRECT_URI =
  'https://concrete-bullhorn-urban.ngrok-free.dev/api/integrations/shopify/callback';

const SHOPIFY_API_VERSION =
  process.env.SHOPIFY_API_VERSION || '2026-10';

function normalizeDomain(input) {
  const cleaned = String(input || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '');

  return /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(cleaned)
    ? cleaned
    : null;
}

function getShopifyConfig() {
  const clientId =
    process.env.SHOPIFY_CLIENT_ID || process.env.SHOPIFY_API_KEY;

  const clientSecret =
    process.env.SHOPIFY_CLIENT_SECRET || process.env.SHOPIFY_API_SECRET;

  let redirectUri = String(
    process.env.SHOPIFY_REDIRECT_URI || ''
  ).trim().replace(/^["']|["']$/g, '');

  if (
    !redirectUri ||
    redirectUri.includes('YOUR-NGROK-DOMAIN')
  ) {
    redirectUri = DEFAULT_SHOPIFY_REDIRECT_URI;
  }

  const scopes =
    process.env.SHOPIFY_SCOPES || 'read_products,read_orders';

  if (!clientId || !clientSecret) {
    throw new Error(
      'Shopify client ID or client secret is missing from backend .env.'
    );
  }

  let parsedRedirect;

  try {
    parsedRedirect = new URL(redirectUri);
  } catch {
    throw new Error('Shopify redirect URI is not a valid URL.');
  }

  if (parsedRedirect.protocol !== 'https:') {
    throw new Error('Shopify redirect URI must use HTTPS.');
  }

  return {
    clientId,
    clientSecret,
    redirectUri,
    scopes,
  };
}

function safeCompare(a, b) {
  const first = Buffer.from(String(a || ''), 'utf8');
  const second = Buffer.from(String(b || ''), 'utf8');

  return (
    first.length === second.length &&
    crypto.timingSafeEqual(first, second)
  );
}

function createState(userId, shopDomain) {
  const payload = {
    userId: String(userId),
    shopDomain,
    createdAt: Date.now(),
    nonce: crypto.randomBytes(16).toString('hex'),
  };

  const encoded = Buffer
    .from(JSON.stringify(payload))
    .toString('base64url');

  const signature = crypto
    .createHmac('sha256', getShopifyConfig().clientSecret)
    .update(encoded)
    .digest('hex');

  return `${encoded}.${signature}`;
}

function verifyState(state) {
  try {
    if (!state) return null;

    const [encoded, suppliedSignature] = String(state).split('.');

    if (!encoded || !suppliedSignature) return null;

    const expectedSignature = crypto
      .createHmac('sha256', getShopifyConfig().clientSecret)
      .update(encoded)
      .digest('hex');

    if (!safeCompare(expectedSignature, suppliedSignature)) {
      return null;
    }

    const payload = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8')
    );

    if (
      !payload.userId ||
      !payload.shopDomain ||
      !payload.createdAt ||
      Date.now() - payload.createdAt > 10 * 60 * 1000 ||
      Date.now() < payload.createdAt ||
      normalizeDomain(payload.shopDomain) !== payload.shopDomain
    ) {
      return null;
    }

    return payload;
  } catch {
    return null;
  }
}

function verifyShopifyHmac(query) {
  const suppliedHmac = query.hmac;

  if (!suppliedHmac || typeof suppliedHmac !== 'string') {
    return false;
  }

  const message = Object.keys(query)
    .filter((key) => key !== 'hmac' && key !== 'signature')
    .sort()
    .map((key) => {
      const value = query[key];

      if (Array.isArray(value) || typeof value === 'object') {
        return null;
      }

      return `${key}=${value}`;
    });

  if (message.includes(null)) return false;

  const digest = crypto
    .createHmac('sha256', getShopifyConfig().clientSecret)
    .update(message.join('&'))
    .digest('hex');

  return safeCompare(digest, suppliedHmac);
}

function getExpiryDate(seconds) {
  return seconds
    ? new Date(Date.now() + Number(seconds) * 1000)
    : null;
}

// POST /api/integrations/shopify/connect
export async function shopifyConnect(req, res) {
  try {
    const shopDomain = normalizeDomain(req.body?.shopDomain);

    if (!shopDomain) {
      return res.status(400).json({
        message:
          'Enter a valid Shopify address, for example my-store.myshopify.com.',
      });
    }

    const { clientId, redirectUri, scopes } = getShopifyConfig();

    const state = createState(req.user._id, shopDomain);

    const authorizationUrl = new URL(
      `https://${shopDomain}/admin/oauth/authorize`
    );

    authorizationUrl.searchParams.set('client_id', clientId);
    authorizationUrl.searchParams.set('scope', scopes);
    authorizationUrl.searchParams.set('redirect_uri', redirectUri);
    authorizationUrl.searchParams.set('state', state);

    console.log('Starting Shopify authorization for:', shopDomain);

    return res.json({
      authorizationUrl: authorizationUrl.toString(),
    });
  } catch (error) {
    console.error('Shopify connect error:', error);

    return res.status(500).json({
      message: error.message || 'Could not start Shopify connection.',
    });
  }
}

// GET /api/integrations/shopify/callback
export async function shopifyCallback(req, res) {
  const frontendUrl =
    process.env.CLIENT_URL || 'http://localhost:5173';

  try {
    const { clientId, clientSecret } = getShopifyConfig();

    const shopDomain = normalizeDomain(req.query.shop);
    const code = req.query.code;
    const state = req.query.state;

    if (!shopDomain || !code || !state) {
      return res.status(400).send(
        'Invalid Shopify callback parameters.'
      );
    }

    if (!verifyShopifyHmac(req.query)) {
      return res.status(400).send(
        'Shopify callback signature is invalid.'
      );
    }

    const statePayload = verifyState(state);

    if (
      !statePayload ||
      statePayload.shopDomain !== shopDomain
    ) {
      return res.status(400).send(
        'Shopify authorization state is invalid or expired. Please connect again.'
      );
    }

    // Exchange authorization code for an EXPIRING offline token.
    const body = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      code: String(code),
      expiring: '1',
    });

    const tokenResponse = await fetch(
      `https://${shopDomain}/admin/oauth/access_token`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body,
      }
    );

    const tokenData = await tokenResponse.json();

    if (
      !tokenResponse.ok ||
      !tokenData.access_token ||
      !tokenData.refresh_token
    ) {
      console.error('Shopify token exchange failed:', {
        status: tokenResponse.status,
        error: tokenData.error,
        errors: tokenData.errors,
      });

      return res.redirect(
        `${frontendUrl}/?shopify=error&reason=token_exchange`
      );
    }

    // Verify the new token against the Shopify store.
    const shopResponse = await fetch(
      `https://${shopDomain}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Shopify-Access-Token': tokenData.access_token,
        },
        body: JSON.stringify({
          query: `
            query {
              shop {
                name
                myshopifyDomain
              }
            }
          `,
        }),
      }
    );

    const shopData = await shopResponse.json();

    if (
      !shopResponse.ok ||
      shopData.errors?.length ||
      !shopData.data?.shop
    ) {
      console.error('Shopify shop lookup failed:', shopData);

      return res.redirect(
        `${frontendUrl}/?shopify=error&reason=shop_lookup`
      );
    }

    const shopName =
      shopData.data.shop.name || shopDomain;

    const account = await ConnectedAccount.findOneAndUpdate(
      {
        userId: statePayload.userId,
        platform: 'shopify',
      },
      {
        $set: {
          status: 'connected',
          accountName: shopName,
          connectedAt: new Date(),
          accessToken: tokenData.access_token,
          refreshToken: tokenData.refresh_token,
          tokenExpiresAt: getExpiryDate(tokenData.expires_in),
          metadata: {
            shopDomain,
            scope: tokenData.scope || '',
            refreshTokenExpiresAt: getExpiryDate(
              tokenData.refresh_token_expires_in
            ),
          },
        },
      },
      {
        upsert: true,
        new: true,
        setDefaultsOnInsert: true,
      }
    );

    if (!account) {
      throw new Error('Could not save Shopify connection.');
    }

    return res.redirect(`${frontendUrl}/?shopify=connected`);
  } catch (error) {
    console.error('Shopify callback error:', error);

    return res.redirect(
      `${frontendUrl}/?shopify=error`
    );
  }
}

// Refresh an expiring offline token when it is close to expiry.
// Other Shopify backend files should use this function before API calls.
export async function getValidShopifyAccessToken(userId) {
  const account = await ConnectedAccount.findOne({
    userId,
    platform: 'shopify',
    status: 'connected',
  });

  if (!account || !account.metadata?.shopDomain) {
    throw new Error('Shopify account is not connected.');
  }

  const now = Date.now();
  const refreshBeforeExpiry = 5 * 60 * 1000;

  if (
    account.accessToken &&
    account.tokenExpiresAt &&
    account.tokenExpiresAt.getTime() > now + refreshBeforeExpiry
  ) {
    return account.accessToken;
  }

  if (!account.refreshToken) {
    throw new Error(
      'Shopify refresh token is missing. Please reconnect Shopify.'
    );
  }

  if (
    account.metadata.refreshTokenExpiresAt &&
    new Date(account.metadata.refreshTokenExpiresAt).getTime() <= now
  ) {
    throw new Error(
      'Shopify refresh token has expired. Please reconnect Shopify.'
    );
  }

  const { clientId, clientSecret } = getShopifyConfig();
  const shopDomain = account.metadata.shopDomain;

  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: 'refresh_token',
    refresh_token: account.refreshToken,
  });

  const response = await fetch(
    `https://${shopDomain}/admin/oauth/access_token`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body,
    }
  );

  const tokenData = await response.json();

  if (
    !response.ok ||
    !tokenData.access_token ||
    !tokenData.refresh_token
  ) {
    console.error('Shopify token refresh failed:', {
      status: response.status,
      error: tokenData.error,
      errors: tokenData.errors,
    });

    if (response.status === 401) {
      account.status = 'error';
      await account.save();
    }

    throw new Error(
      'Could not refresh Shopify access token. Please reconnect Shopify.'
    );
  }

  // Save both rotated tokens together.
  account.accessToken = tokenData.access_token;
  account.refreshToken = tokenData.refresh_token;
  account.tokenExpiresAt = getExpiryDate(tokenData.expires_in);

  account.metadata = {
    ...account.metadata,
    refreshTokenExpiresAt: getExpiryDate(
      tokenData.refresh_token_expires_in
    ),
    scope: tokenData.scope || account.metadata.scope || '',
  };

  await account.save();

  return account.accessToken;
}

// GET /api/integrations/shopify/status
export async function shopifyStatus(req, res) {
  try {
    const account = await ConnectedAccount.findOne({
      userId: req.user._id,
      platform: 'shopify',
    });

    return res.json({
      connected: account?.status === 'connected',
      accountName: account?.accountName || null,
      shopDomain: account?.metadata?.shopDomain || null,
      connectedAt: account?.connectedAt || null,
      tokenExpiresAt: account?.tokenExpiresAt || null,
    });
  } catch (error) {
    console.error('Shopify status error:', error);

    return res.status(500).json({
      message: 'Could not retrieve Shopify connection status.',
    });
  }
}

// POST /api/integrations/shopify/disconnect
export async function shopifyDisconnect(req, res) {
  try {
    await ConnectedAccount.findOneAndUpdate(
      {
        userId: req.user._id,
        platform: 'shopify',
      },
      {
        $set: {
          status: 'disconnected',
          connectedAt: null,
          accessToken: null,
          refreshToken: null,
          tokenExpiresAt: null,
          metadata: {},
        },
      }
    );

    return res.json({
      connected: false,
      message: 'Shopify disconnected successfully.',
    });
  } catch (error) {
    console.error('Shopify disconnect error:', error);

    return res.status(500).json({
      message: 'Could not disconnect Shopify.',
    });
  }
}
