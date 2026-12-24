import jwt from 'jsonwebtoken';
import User from '../models/User.js';
import School from '../models/School.js';

export async function attachSchoolBranding(userObj) {
  if (!userObj || !userObj.schoolId) return userObj;
  const school = await School.findById(userObj.schoolId)
    .select('schoolCode schoolName displayName tagline logoUrl isActive')
    .lean();
  if (!school || school.isActive === false) {
    const error = new Error('This school is inactive. Contact the school administrator.');
    error.status = 403;
    throw error;
  }
  if (school) {
    userObj.schoolBranding = {
      schoolCode: school.schoolCode,
      schoolName: school.schoolName,
      displayName: school.displayName || school.schoolName,
      tagline: school.tagline || '',
      logoUrl: school.logoUrl || ''
    };
  }
  return userObj;
}

function getJwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (secret) return secret;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('JWT_SECRET environment variable must be set in production.');
  }
  return 'jee_neet_standalone_secret_2026_x9k2';
}

export function signToken(user) {
  return jwt.sign(
    { id: user._id.toString(), role: user.role, email: user.email },
    getJwtSecret(),
    { expiresIn: '7d' }
  );
}

export async function requireAuth(req, res, next) {
  try {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    if (!token) {
      return res.status(401).json({ message: 'Authentication required' });
    }
    const decoded = jwt.verify(token, getJwtSecret());
    const user = await User.findById(decoded.id).select('-passwordHash -approvalStatus').lean();
    if (!user) {
      return res.status(401).json({ message: 'User not found' });
    }
    // Track active logged-in presence
    const cutoff = new Date(Date.now() - 30000);
    if (!user.lastSeenAt || user.lastSeenAt < cutoff) {
      User.updateOne({ _id: user._id, $or: [{ lastSeenAt: null }, { lastSeenAt: { $lt: cutoff } }] },
        { $set: { lastSeenAt: new Date() } }).catch(() => {});
    }
    req.user = await attachSchoolBranding(user);
    next();
  } catch (err) {
    if (err.status === 403) return res.status(403).json({ message: err.message });
    return res.status(401).json({ message: 'Invalid or expired token' });
  }
}

export function requireAdmin(req, res, next) {
  if (!req.user || !['admin', 'super_admin'].includes(req.user.role)) {
    return res.status(403).json({ message: 'Admin access required' });
  }
  next();
}

export function requireSuperAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'super_admin') {
    return res.status(403).json({ message: 'Super Admin access required' });
  }
  next();
}
