import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const outDir = path.join(rootDir, 'public');
const require = createRequire(import.meta.url);

const STATIC_ASSETS = [
  'index.html',
  'styles.css',
  'config.js',
  'payroll.js',
  'realtime.js',
  'app.js',
  'sw.js',
  'manifest.json',
  'icon.svg',
];

// 1. Verify all required files exist
for (const rel of [...STATIC_ASSETS, 'api/config.js', 'api/health.js', 'api/telegram-webhook.js', 'supabase/schema.sql']) {
  const full = path.join(rootDir, rel);
  assert.ok(fs.existsSync(full), `Missing required project file: ${rel}`);
}

// 2. Verify JSON validity
JSON.parse(fs.readFileSync(path.join(rootDir, 'manifest.json'), 'utf8'));
JSON.parse(fs.readFileSync(path.join(rootDir, 'vercel.json'), 'utf8'));

// 3. Cross-check all DOM IDs referenced via $('...') in app.js against index.html
const html = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
const appJs = fs.readFileSync(path.join(rootDir, 'app.js'), 'utf8');
const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
const appIds = new Set([
  ...[...appJs.matchAll(/\$\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]),
  ...[...appJs.matchAll(/getElementById\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]),
]);
const missingIds = [...appIds].filter((id) => !htmlIds.has(id));
assert.deepEqual(missingIds, [], `DOM IDs referenced in app.js missing from index.html: ${missingIds.join(', ')}`);

// 4. Cross-check RPC names and parameter keys against supabase/schema.sql
const sql = fs.readFileSync(path.join(rootDir, 'supabase/schema.sql'), 'utf8');
const sqlFuncs = new Map();
const reSql = /CREATE OR REPLACE FUNCTION public\.(rpc_[a-z0-9_]+)\s*\(([\s\S]*?)\)\s*RETURNS/gi;
let match;
while ((match = reSql.exec(sql)) !== null) {
  const params = [...match[2].matchAll(/\b(p_[a-z0-9_]+)\b/gi)].map((x) => x[1]);
  sqlFuncs.set(match[1], new Set(params));
}
const reRpc = /callRpc\(\s*['"](rpc_[a-z0-9_]+)['"](?:\s*,\s*\{([\s\S]*?)\})?\s*\)/g;
while ((match = reRpc.exec(appJs)) !== null) {
  const fnName = match[1];
  assert.ok(sqlFuncs.has(fnName), `RPC ${fnName} called in app.js is missing in supabase/schema.sql`);
  if (match[2]) {
    const allowed = sqlFuncs.get(fnName);
    for (const keyMatch of match[2].matchAll(/\b(p_[a-z0-9_]+)\s*:/g)) {
      assert.ok(allowed.has(keyMatch[1]), `RPC param ${keyMatch[1]} not found on ${fnName}`);
    }
  }
}

// 5. Run PayrollEngine deterministic unit assertions
const P = require(path.join(rootDir, 'payroll.js'));
const sampleUser = {
  id: 'u1',
  full_name: 'Ğofurjon Oşpaz',
  position_title: 'Bosh oshpaz',
  is_approved: true,
  is_active: true,
  employment_status: 'active',
  hourly_rate_uzs: 30000,
  standard_daily_hours: 8,
  overtime_multiplier: 1.5,
};
const closedShift = P.computeShiftBreakdown(
  {
    id: 'l1',
    user_id: 'u1',
    work_date: '2026-12-10',
    status: 'Ishda',
    arrival_time: '08:00',
    departure_time: '19:00',
    hourly_rate_snapshot: 30000,
    standard_hours_snapshot: 8,
    overtime_multiplier_snapshot: 1.5,
  },
  [
    { id: 'e1', log_id: 'l1', exit_time: '13:00', return_time: '14:00', is_paid: false, status: 'approved' },
    { id: 'e2', log_id: 'l1', exit_time: '16:00', return_time: '16:30', is_paid: true, status: 'approved' },
  ],
  sampleUser
);
// Gross 11h (660m) - 60m unpaid = 600m (10h) net => 8h regular (240,000) + 2h OT @ 1.5x (90,000) = 330,000 UZS
assert.equal(closedShift.grossMinutes, 660);
assert.equal(closedShift.unpaidExitMinutes, 60);
assert.equal(closedShift.paidExitMinutes, 30);
assert.equal(closedShift.netWorkedMinutes, 600);
assert.equal(closedShift.regularPayUzs, 240000);
assert.equal(closedShift.overtimePayUzs, 90000);

const openShift = P.computeShiftBreakdown(
  {
    id: 'l2',
    user_id: 'u1',
    work_date: '2026-12-11',
    status: 'Ishda',
    arrival_time: '09:00',
    departure_time: '',
  },
  [],
  sampleUser
);
assert.equal(openShift.isOpenShift, true);
assert.equal(openShift.totalShiftPayUzs, 0);

const longShift = P.computeShiftBreakdown(
  {
    id: 'l3',
    user_id: 'u1',
    work_date: '2026-12-12',
    status: 'Ishda',
    arrival_time: '07:00',
    departure_time: '22:00',
  },
  [],
  sampleUser
);
assert.equal(longShift.flaggedLongShift, true);

const company = P.computeCompanyPayroll({
  users: [sampleUser],
  logs: [
    {
      id: 'l1',
      user_id: 'u1',
      work_date: '2026-12-10',
      status: 'Ishda',
      arrival_time: '08:00',
      departure_time: '19:00',
      hourly_rate_snapshot: 30000,
      standard_hours_snapshot: 8,
      overtime_multiplier_snapshot: 1.5,
    },
  ],
  exits: [{ id: 'e1', attendance_id: 'l1', user_id: 'u1', work_date: '2026-12-10', exit_time: '13:00', return_time: '14:00', is_paid: false, status: 'approved' }],
  rewards: [{ id: 't1', user_id: 'u1', work_date: '2026-12-10', task_title: 'Inventarizatsiya', amount_uzs: 50000 }],
  adjustments: [
    { id: 'a1', user_id: 'u1', work_date: '2026-12-10', kind: 'bonus', amount_uzs: 20000 },
    { id: 'a2', user_id: 'u1', work_date: '2026-12-10', kind: 'penalty', amount_uzs: 15000 },
  ],
  fromDate: '2026-12-01',
  toDate: '2026-12-31',
});
assert.equal(company.totals.netPayableUzs, 385000);

const csv = P.buildPayrollCsv(company, '2026-12-01', '2026-12-31');
assert.ok(csv.startsWith('\uFEFF'), 'Payroll CSV must begin with UTF-8 BOM');
assert.ok(csv.includes('Ğofurjon Oşpaz'), 'Payroll CSV must preserve Uzbek Latin characters');

// 6. Assemble clean static output in public/
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });
for (const asset of STATIC_ASSETS) {
  fs.copyFileSync(path.join(rootDir, asset), path.join(outDir, asset));
}

console.log(`[build] Verified ${STATIC_ASSETS.length} static assets, ${appIds.size} DOM bindings, ${sqlFuncs.size} SQL RPCs, and payroll unit assertions -> public/`);
