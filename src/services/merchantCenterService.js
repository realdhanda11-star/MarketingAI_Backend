
const TOKEN_URL = 'https://oauth2.googleapis.com/token';

const MERCHANT_API = 'https://merchantapi.googleapis.com';

function getAccountId(account) {
  return String(
    account.metadata?.accountId ||
    process.env.MERCHANT_CENTER_ACCOUNT_ID ||
    ''
  ).replace(/-/g, '');
}

// Get or refresh Google access token
async function getAccessToken(account) {
  const expiry = account.tokenExpiresAt
    ? new Date(account.tokenExpiresAt).getTime()
    : 0;

  if (account.accessToken && expiry > Date.now() + 60000) {
    return account.accessToken;
  }

  if (!account.refreshToken) {
    throw new Error(
      'Merchant Center refresh token is missing. Please reconnect Google.'
    );
  }

  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID,
      client_secret: process.env.GOOGLE_CLIENT_SECRET,
      refresh_token: account.refreshToken,
      grant_type: 'refresh_token',
    }),
  });

  const data = await response.json();

  if (!response.ok) {
    throw new Error(
      data.error_description ||
      data.error ||
      'Could not refresh Google access token'
    );
  }

  account.accessToken = data.access_token;

  account.tokenExpiresAt = new Date(
    Date.now() + (data.expires_in || 3600) * 1000
  );

  await account.save();

  return account.accessToken;
}

// Shared Merchant API request helper
async function merchantRequest(account, endpoint, options = {}) {
  const accessToken = await getAccessToken(account);

  const response = await fetch(`${MERCHANT_API}${endpoint}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      ...options.headers,
    },
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const message =
      data.error?.message ||
      data.error_description ||
      `Merchant API request failed (${response.status})`;

    throw new Error(message);
  }

  return data;
}

// Register Google Cloud project with Merchant Center
export async function registerMerchantCenterProject(
  account,
  accountId,
  developerEmail
) {
  if (!accountId) {
    throw new Error('Merchant Center account ID is required');
  }

  if (!developerEmail) {
    throw new Error(
      'MERCHANT_CENTER_DEVELOPER_EMAIL is missing from backend .env'
    );
  }

  const result = await merchantRequest(
    account,
    `/accounts/v1/accounts/${encodeURIComponent(accountId)}/developerRegistration:registerGcp`,
    {
      method: 'POST',
      body: JSON.stringify({
        developerEmail,
      }),
    }
  );

  console.log('Merchant Center project registration response:', result);

  return result;
}

// Fetch Merchant Center products
export async function getMerchantCenterProducts(account) {
  const accountId = getAccountId(account);

  if (!accountId) {
    throw new Error('Merchant Center account ID is missing');
  }

  const allProducts = [];
  let pageToken = '';

  do {
    const params = new URLSearchParams({
      pageSize: '250',
    });

    if (pageToken) {
      params.set('pageToken', pageToken);
    }

    const data = await merchantRequest(
      account,
      `/products/v1/accounts/${encodeURIComponent(accountId)}/products?${params}`
    );

    allProducts.push(...(data.products || []));
    pageToken = data.nextPageToken || '';

  } while (pageToken);

  console.log('Merchant Center products retrieved:', allProducts.length);

  console.log(
  'FIRST MERCHANT PRODUCT:',
  JSON.stringify(allProducts[0], null, 2)
);

  return allProducts;
}
