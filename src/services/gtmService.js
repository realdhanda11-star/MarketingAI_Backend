
import ConnectedAccount from '../models/ConnectedAccount.js';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GTM_API = 'https://tagmanager.googleapis.com/tagmanager/v2';

async function getAccessToken(account) {
  const expiry = account.tokenExpiresAt
    ? new Date(account.tokenExpiresAt).getTime()
    : 0;

  if (account.accessToken && expiry > Date.now() + 60000) {
    return account.accessToken;
  }

  if (!account.refreshToken) {
    throw new Error('GTM refresh token is missing. Reconnect GTM.');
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

  if (!response.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || 'GTM token refresh failed');
  }

  account.accessToken = data.access_token;
  account.tokenExpiresAt = new Date(
    Date.now() + (data.expires_in || 3600) * 1000
  );

  await account.save();

  return account.accessToken;
}

export async function getGTMAccounts(userId) {
  const account = await ConnectedAccount.findOne({
    userId,
    platform: 'gtm',
    status: 'connected',
  });

  if (!account) return [];

  const accessToken = await getAccessToken(account);

  const response = await fetch(`${GTM_API}/accounts`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  const data = await response.json();

  if (!response.ok) {
    throw new Error(
      data.error?.message || 'Could not fetch GTM accounts'
    );
  }

  return (data.account || []).map(item => ({
    accountId: item.accountId,
    name: item.name,
    path: item.path,
    shareData: item.shareData || null,
  }));
}
