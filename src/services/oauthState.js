import jwt from 'jsonwebtoken';

export function signOAuthState(userId, platform) {
  return jwt.sign({ userId, platform, purpose: 'oauth' }, process.env.JWT_SECRET, { expiresIn: '10m' });
}

export function verifyOAuthState(state, platform) {
  try {
    const payload = jwt.verify(state, process.env.JWT_SECRET);
    if (payload.purpose !== 'oauth' || payload.platform !== platform) return null;
    return payload.userId;
  } catch {
    return null;
  }
}
