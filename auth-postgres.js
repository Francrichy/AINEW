import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

const asyncRoute = handler => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);\n\nfunction secretFrom(env) {
  const secret = String(env.JWT_SECRET || '');
  if (secret.length < 32 || secret === 'badilisha-hii') throw new Error('JWT_SECRET lazima iwe siri salama yenye angalau herufi 32 kabla ya AINEW PostgreSQL kuanzishwa.');
  return secret;
}

function normalizePhone(value) {
  let digits = String(value || '').replace(/[\\s\\-().]/g, '');
  if (digits.startsWith('+')) digits = digits.slice(1);
  if (/^0[67]\\d{8}$/.test(digits)) digits = '255' + digits.slice(1);
  else if (/^[67]\\d{8}$/.test(digits)) digits = '255' + digits;
  return /^255[67]\\d{8}$/.test(digits) || (/^\\d{10,15}$/.test(digits) && digits[0] !== '0') ? digits : null;
}

export function createPostgresAuth({ db, env = process.env }) {
  if (!db?.query) throw new TypeError('PostgreSQL database is required.');
  const secret = secretFrom(env);
  const sign = user => jwt.sign({ id: user.id }, secret, { expiresIn: '30d' });

  async function authenticate(req, _res, next) {
    try {
      const authorization = String(req.headers.authorization || '');
      if (!authorization.startsWith('Bearer ')) { req.user = null; return next(); }
      const payload = jwt.verify(authorization.slice(7), secret);
      const result = await db.query('SELECT * FROM users WHERE id=$1', [payload.id]);
      const user = result.rows[0] || null;
      if (user && user.plan !== 'free' && Number(user.expires) < Date.now()) {
        await db.query("UPDATE users SET plan='free',credit_used=0 WHERE id=$1", [user.id]);
        user.plan = 'free';
        user.credit_used = 0;
      }
      req.user = user;
    } catch {
      req.user = null;
    }
    return next();
  }

  return Object.freeze({ authenticate, sign });
}

export function registerPostgresAuthRoutes(app, { db, env = process.env }) {
  const auth = createPostgresAuth({ db, env });
  app.post('/api/register', asyncRoute(async (req, res) => {
    const { login, email, phone, name, password } = req.body || {};
    let normalizedEmail = null, normalizedPhone = null, invalidPhone = false;
    for (const value of [login, phone, email]) {
      const candidate = String(value || '').trim();
      if (!candidate) continue;
      if (candidate.includes('@')) normalizedEmail ||= candidate.toLowerCase();
      else {
        const normalized = normalizePhone(candidate);
        if (normalized) normalizedPhone ||= normalized;
        else invalidPhone = true;
      }
    }
    if (invalidPhone) return res.status(400).json({ error: 'Namba ya simu si sahihi. Mfano: 0712345678' });
    if (!normalizedEmail && !normalizedPhone) return res.status(400).json({ error: 'Weka namba ya simu au barua pepe.' });
    if (normalizedEmail && !/^\\S+@\\S+\\.\\S+$/.test(normalizedEmail)) return res.status(400).json({ error: 'Barua pepe si sahihi.' });
    if (typeof password !== 'string' || password.length < 6) return res.status(400).json({ error: 'Nenosiri liwe na angalau herufi 6.' });
    try {
      const hash = await bcrypt.hash(password, 10);
      const result = await db.query(
        'INSERT INTO users(email,phone,name,pass,created) VALUES($1,$2,$3,$4,$5) RETURNING id',
        [normalizedEmail, normalizedPhone, String(name || '').slice(0, 60), hash, Date.now()],
      );
      return res.json({ token: auth.sign({ id: result.rows[0].id }) });
    } catch (error) {
      if (error.code === '23505') return res.status(409).json({ error: 'Namba ya simu au barua pepe hii tayari imesajiliwa.' });
      throw error;
    }
  }));

  app.post('/api/login', asyncRoute(async (req, res) => {
    const login = String(req.body?.login || req.body?.email || '').trim();
    const userResult = login.includes('@')
      ? await db.query('SELECT * FROM users WHERE email=$1', [login.toLowerCase()])
      : await db.query('SELECT * FROM users WHERE phone=$1', [normalizePhone(login)]);
    const user = userResult.rows[0];
    if (!user || !(await bcrypt.compare(String(req.body?.password || ''), user.pass || ''))) {
      return res.status(401).json({ error: 'Simu/barua pepe au nenosiri si sahihi.' });
    }
    return res.json({ token: auth.sign(user) });
  });
  return auth;
}
