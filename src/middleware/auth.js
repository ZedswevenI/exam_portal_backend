import jwt from 'jsonwebtoken';
import User from '../models/User.js';
import School from '../models/School.js';

export async function attachSchoolBranding(userObj) {
  if (!userObj || !userObj.schoolId) return userObj;
  const school = await School.findById(userObj.schoolId)
    .select('schoolCode schoolName displayName tagline logoUrl')
    .lean();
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

export function signToken(user) {
  return jwt.sign(
    { id: user._id.toString(), role: user.role, email: user.email },
    process.env.JWT_SECRET || 'jee_neet_standalone_secret_2026_x9k2',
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
    const decoded = jwt.verify(token, process.env.JWT_SECRET || 'jee_neet_standalone_secret_2026_x9k2');
    const user = await User.findById(decoded.id).select('-passwordHash').lean();
    if (!user) {
      return res.status(401).json({ message: 'User not found' });
    }
    // Track active logged-in presence
    User.updateOne({ _id: user._id }, { $set: { lastSeenAt: new Date() } }).catch(() => {});
    req.user = await attachSchoolBranding(user);
    next();
  } catch (err) {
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
