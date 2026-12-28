
import ConnectedAccount from '../models/ConnectedAccount.js';

const SHOPIFY_API_VERSION =
  process.env.SHOPIFY_API_VERSION || '2026-10';

const REFRESH_BEFORE_EXPIRY = 5 * 60 * 1000;

function getExpiryDate(seconds) {
  return seconds
    ? new Date(Date.now() + Number(seconds) * 1000)
    : null;
}

async function refreshShopifyToken(account) {
  const shopDomain = account.metadata?.shopDomain;

  const clientId =
    process.env.SHOPIFY_CLIENT_ID || process.env.SHOPIFY_API_KEY;

  const clientSecret =
    process.env.SHOPIFY_CLIENT_SECRET || process.env.SHOPIFY_API_SECRET;

  if (!shopDomain || !account.refreshToken) {
    throw new Error(
      'Shopify refresh token is missing. Please reconnect your store.'
    );
  }

  if (!clientId || !clientSecret) {
    throw new Error('Shopify app credentials are missing.');
  }

  const refreshTokenExpiresAt =
    account.metadata?.refreshTokenExpiresAt;

  if (
    refreshTokenExpiresAt &&
    new Date(refreshTokenExpiresAt).getTime() <= Date.now()
  ) {
    throw new Error(
      'Shopify refresh token has expired. Please reconnect your store.'
    );
  }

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

    throw new Error(
      'Shopify token refresh failed. Please reconnect your store.'
    );
  }

  // Shopify rotates both tokens. Save the new pair.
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

  return {
    domain: shopDomain,
    token: account.accessToken,
  };
}

async function getCredentials(userId) {
  if (!userId) return null;

  const account = await ConnectedAccount.findOne({
    userId,
    platform: 'shopify',
    status: 'connected',
  });

  if (!account?.accessToken || !account?.metadata?.shopDomain) {
    return null;
  }

  const expiry = account.tokenExpiresAt
    ? new Date(account.tokenExpiresAt).getTime()
    : null;

  // Do not reuse old non-expiring tokens.
  if (!expiry || !Number.isFinite(expiry)) {
    return refreshShopifyToken(account);
  }

  // Reuse the token if it has more than 5 minutes remaining.
  if (expiry > Date.now() + REFRESH_BEFORE_EXPIRY) {
    return {
      domain: account.metadata.shopDomain,
      token: account.accessToken,
    };
  }

  // Refresh the expiring offline token.
  return refreshShopifyToken(account);
}

async function shopifyGraphQL(creds, query, variables = {}) {
  const response = await fetch(
    `https://${creds.domain}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Shopify-Access-Token': creds.token,
      },
      body: JSON.stringify({ query, variables }),
    }
  );

  const result = await response.json();

  if (!response.ok || result.errors?.length) {
    console.error(
      'Shopify GraphQL error:',
      result.errors || result
    );

    throw new Error('Shopify API request failed.');
  }

  return result.data;
}

export async function getShopifyProducts({ userId } = {}) {
  try {
    const creds = await getCredentials(userId);

    if (!creds) return null;

    const data = await shopifyGraphQL(
      creds,
      `
        query GetProducts {
          products(first: 50, sortKey: UPDATED_AT, reverse: true) {
            edges {
              node {
                id
                title
                status
                variants(first: 1) {
                  edges {
                    node {
                      sku
                      price
                      inventoryQuantity
                    }
                  }
                }
              }
            }
          }
        }
      `
    );

    const products = data.products.edges || [];

    return products.map(({ node }) => {
      const variant = node.variants?.edges?.[0]?.node || {};
      const inventory = Number(variant.inventoryQuantity || 0);
      const price = Number(variant.price || 0);

      let status = 'in-stock';

      if (inventory === 0) {
        status = 'out-of-stock';
      } else if (inventory < 20) {
        status = 'low-stock';
      }

      return {
        _id: node.id,
        name: node.title,
        sku: variant.sku || '',
        price,
        inventory,
        unitsSold: 0,
        revenue: 0,
        trend: 0,
        status,
        productStatus: node.status,
      };
    });
  } catch (error) {
    console.error('Shopify products error:', error);
    return null;
  }
}

export async function getShopifyOrders({ userId } = {}) {
  try {
    const creds = await getCredentials(userId);

    if (!creds) return null;

    const data = await shopifyGraphQL(
      creds,
      `
        query GetOrders {
          orders(
            first: 50,
            sortKey: CREATED_AT,
            reverse: true,
            query: "status:any"
          ) {
            edges {
              node {
                id
                name
                createdAt
                displayFinancialStatus
                totalPriceSet {
                  shopMoney {
                    amount
                    currencyCode
                  }
                }
              }
            }
          }
        }
      `
    );

    const orders = data.orders.edges || [];

    const totalRevenue = orders.reduce((sum, { node }) => {
      return (
        sum +
        Number(node.totalPriceSet?.shopMoney?.amount || 0)
      );
    }, 0);

    const totalOrders = orders.length;

    return {
      totalRevenue: Number(totalRevenue.toFixed(2)),
      totalOrders,
      aov:
        totalOrders > 0
          ? Number((totalRevenue / totalOrders).toFixed(2))
          : 0,
      currency:
        orders[0]?.node?.totalPriceSet?.shopMoney?.currencyCode ||
        null,
    };
  } catch (error) {
    console.error('Shopify orders error:', error);
    return null;
  }
}
