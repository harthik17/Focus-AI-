require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
const fs = require('fs');
const os = require('os');
const path = require('path');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const JWT_SECRET = process.env.JWT_SECRET;
if ((!JWT_SECRET || JWT_SECRET.length < 32) && !process.env.VERCEL) {
  console.error('Set JWT_SECRET in backend/.env to a random string of at least 32 characters.');
  process.exit(1);
}
const DB_FILE = process.env.VERCEL
  ? path.join(os.tmpdir(), 'focusguard-db.json')
  : path.join(__dirname, 'data', 'db.json');
const emptyDb = () => ({ users: [], tasks: [], activity: [], settings: [] });
function readDb() {
  try { return JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); }
  catch { return emptyDb(); }
}
function writeDb(db) {
  fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
  const temp = DB_FILE + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(db, null, 2));
  fs.renameSync(temp, DB_FILE);
}
if (!fs.existsSync(DB_FILE)) writeDb(emptyDb());

app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(cors({ origin: true, credentials: false }));
app.use(express.json({ limit: '32kb' }));
app.use('/api/auth', rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false }));

function hasValidSecret(res) {
  if (JWT_SECRET && JWT_SECRET.length >= 32) return true;
  res.status(503).json({ message: 'Server JWT_SECRET is not configured.' });
  return false;
}

function auth(req, res, next) {
  if (!hasValidSecret(res)) return;
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  try {
    if (!token) throw new Error('Missing token');
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ message: 'Your session has expired. Please sign in again.' });
  }
}
function safeUser(user) { return { id: user.id, email: user.email, createdAt: user.createdAt }; }
function id() { return require('crypto').randomUUID(); }

app.get('/api/health', (req,res) => res.json({ status: 'ok', service: 'FocusGuard AI API' }));

app.post('/api/auth/signup', async (req,res) => {
  if (!hasValidSecret(res)) return;
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({message:'Enter a valid email address.'});
    if (password.length < 8) return res.status(400).json({message:'Password must be at least 8 characters.'});
    const db = readDb();
    if (db.users.some(u => u.email === email)) return res.status(409).json({message:'An account with this email already exists.'});
    const user = { id:id(), email, passwordHash: await bcrypt.hash(password, 12), createdAt:new Date().toISOString() };
    db.users.push(user); writeDb(db);
    const token = jwt.sign({ sub:user.id, email:user.email }, JWT_SECRET, { expiresIn:'7d' });
    res.status(201).json({ token, user:safeUser(user) });
  } catch (e) { console.error(e); res.status(500).json({message:'Could not create account.'}); }
});

app.post('/api/auth/login', async (req,res) => {
  if (!hasValidSecret(res)) return;
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    const db = readDb();
    const user = db.users.find(u => u.email === email);
    if (!user || !(await bcrypt.compare(password, user.passwordHash)))
      return res.status(401).json({message:'Incorrect email or password.'});
    const token = jwt.sign({ sub:user.id, email:user.email }, JWT_SECRET, { expiresIn:'7d' });
    res.json({ token, user:safeUser(user) });
  } catch (e) { console.error(e); res.status(500).json({message:'Could not sign in.'}); }
});

app.get('/api/me', auth, (req,res) => {
  const user = readDb().users.find(u => u.id === req.user.sub);
  if (!user) return res.status(404).json({message:'Account not found.'});
  res.json({user:safeUser(user)});
});

app.get('/api/tasks', auth, (req,res) => {
  const tasks = readDb().tasks.filter(t => t.userId === req.user.sub).sort((a,b) => b.createdAt.localeCompare(a.createdAt));
  res.json({tasks});
});
app.post('/api/tasks', auth, (req,res) => {
  const title = String(req.body.title || '').trim();
  if (!title || title.length > 180) return res.status(400).json({message:'Task title must be between 1 and 180 characters.'});
  const db = readDb();
  const task = {id:id(), userId:req.user.sub, title, completed:false, createdAt:new Date().toISOString()};
  db.tasks.push(task); writeDb(db); res.status(201).json({task});
});
app.patch('/api/tasks/:id', auth, (req,res) => {
  const db = readDb(); const task = db.tasks.find(t => t.id === req.params.id && t.userId === req.user.sub);
  if (!task) return res.status(404).json({message:'Task not found.'});
  if (typeof req.body.completed === 'boolean') task.completed = req.body.completed;
  if (typeof req.body.title === 'string' && req.body.title.trim()) task.title = req.body.title.trim().slice(0,180);
  writeDb(db); res.json({task});
});
app.delete('/api/tasks/:id', auth, (req,res) => {
  const db = readDb(); const before = db.tasks.length;
  db.tasks = db.tasks.filter(t => !(t.id === req.params.id && t.userId === req.user.sub));
  writeDb(db); res.json({deleted:db.tasks.length !== before});
});

app.get('/api/settings', auth, (req,res) => {
  const item = readDb().settings.find(s => s.userId === req.user.sub);
  res.json({settings:item?.value || {}});
});
app.put('/api/settings', auth, (req,res) => {
  const db = readDb(); let item = db.settings.find(s => s.userId === req.user.sub);
  const value = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  if (item) item.value = value; else db.settings.push({userId:req.user.sub,value});
  writeDb(db); res.json({settings:value});
});

app.post('/api/activity', auth, (req,res) => {
  const event = String(req.body.event || '').slice(0,40);
  const domain = String(req.body.domain || '').slice(0,253);
  const count = Math.max(0, Math.min(10000, Number(req.body.count) || 0));
  const db = readDb();
  const record = {id:id(),userId:req.user.sub,event,domain,count,createdAt:new Date().toISOString()};
  db.activity.push(record);
  if (db.activity.length > 10000) db.activity = db.activity.slice(-10000);
  writeDb(db); res.status(201).json({activity:record});
});
app.get('/api/activity', auth, (req,res) => {
  const activity = readDb().activity.filter(a => a.userId === req.user.sub).slice(-100);
  res.json({activity});
});

app.use((err,req,res,next) => {
  console.error(err);
  res.status(500).json({message:'Unexpected server error.'});
});

if (require.main === module && !process.env.VERCEL) {
  app.listen(PORT, () => console.log(`FocusGuard API running at http://localhost:${PORT}`));
}

module.exports = app;
