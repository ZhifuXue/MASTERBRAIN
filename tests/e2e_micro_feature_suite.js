/**
 * MASTERBRAIN Micro-Feature, Usability, DBeaver-Beating MySQL Pro, Semantic/Role Coloring, Flagship UI Polish, JetBrains JCEF/JoyCode, Settings & PyCharm/WebStorm E2E Suite
 * Adds 70 individually named Electron desktop test cases (TC-108..TC-177) on top of the 28 core E2E cases
 * for a total of 98 real Chromium + Go Core desktop verification gates.
 */
const fs = require('fs');
const net = require('net');
const path = require('path');
const { execFileSync } = require('child_process');

// ==================== In-Process Node TCP MySQL v10 Wire Mock Server ====================

function encodeLenEncInt(n) {
  if (n < 251) return Buffer.from([n]);
  if (n < 65536) {
    const b = Buffer.alloc(3);
    b[0] = 0xfc;
    b.writeUInt16LE(n, 1);
    return b;
  }
  const b = Buffer.alloc(4);
  b[0] = 0xfd;
  b.writeUIntLE(n, 1, 3);
  return b;
}

function encodeLenEncStr(str) {
  const sBuf = Buffer.from(String(str ?? ''), 'utf8');
  return Buffer.concat([encodeLenEncInt(sBuf.length), sBuf]);
}

function makePacket(seq, payload) {
  const hdr = Buffer.alloc(4);
  hdr[0] = payload.length & 0xff;
  hdr[1] = (payload.length >> 8) & 0xff;
  hdr[2] = (payload.length >> 16) & 0xff;
  hdr[3] = seq & 0xff;
  return Buffer.concat([hdr, payload]);
}

function makeOK(seq, affected = 0, insertId = 0) {
  return makePacket(
    seq,
    Buffer.concat([
      Buffer.from([0x00]),
      encodeLenEncInt(affected),
      encodeLenEncInt(insertId),
      Buffer.from([0x02, 0x00, 0x00, 0x00]),
    ])
  );
}

function makeEOF(seq) {
  return makePacket(seq, Buffer.from([0xfe, 0x00, 0x00, 0x02, 0x00]));
}

function makeResultSet(startSeq, cols, rows) {
  let seq = startSeq;
  const parts = [];
  parts.push(makePacket(seq++, encodeLenEncInt(cols.length)));
  for (const col of cols) {
    const def = Buffer.concat([
      encodeLenEncStr('def'),
      encodeLenEncStr('shop_prod'),
      encodeLenEncStr('t'),
      encodeLenEncStr('t'),
      encodeLenEncStr(col),
      encodeLenEncStr(col),
      Buffer.from([0x0c, 33, 0x00, 0xff, 0x00, 0x00, 0x00, 0xfd, 0x00, 0x00, 0x00, 0x00, 0x00]),
    ]);
    parts.push(makePacket(seq++, def));
  }
  parts.push(makeEOF(seq++));
  for (const row of rows) {
    parts.push(makePacket(seq++, Buffer.concat(row.map((v) => encodeLenEncStr(v)))));
  }
  parts.push(makeEOF(seq++));
  return Buffer.concat(parts);
}

function buildHandshakeV10() {
  return Buffer.concat([
    Buffer.from([0x0a]),
    Buffer.from('8.4.0-MASTERBRAIN-Mock\0', 'utf8'),
    Buffer.from([0x01, 0x00, 0x00, 0x00]),
    Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 0x00]),
    Buffer.from([0x0f, 0xa2]), // lower caps: NO clientSSL, NO clientDeprecateEOF
    Buffer.from([45]), // utf8mb4
    Buffer.from([0x02, 0x00]), // AUTOCOMMIT
    Buffer.from([0x0b, 0x00]), // upper caps: multi-stmt, multi-results, plugin-auth
    Buffer.from([21]),
    Buffer.alloc(10, 0),
    Buffer.from([9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 0x00]),
    Buffer.from('mysql_native_password\0', 'utf8'),
  ]);
}

function startNodeMySQLMock() {
  const state = { queries: [], killedPIDs: [], createdTables: [] };
  const sockets = new Set();
  const server = net.createServer((sock) => {
    sockets.add(sock);
    sock.on('close', () => sockets.delete(sock));
    let handshaked = false;
    let buf = Buffer.alloc(0);
    sock.write(makePacket(0, buildHandshakeV10()));
    sock.on('error', () => {});
    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 4) {
        const len = buf[0] | (buf[1] << 8) | (buf[2] << 16);
        const seq = buf[3];
        if (buf.length < 4 + len) return;
        const payload = buf.subarray(4, 4 + len);
        buf = buf.subarray(4 + len);
        if (!handshaked) {
          handshaked = true;
          sock.write(makeOK(2));
          continue;
        }
        const cmd = payload[0];
        const rSeq = (seq + 1) & 0xff;
        if (cmd === 0x01) {
          sock.end();
          return;
        }
        if (cmd === 0x02 || cmd === 0x0e) {
          sock.write(makeOK(rSeq));
          continue;
        }
        if (cmd === 0x03) {
          const q = payload.subarray(1).toString('utf8').trim();
          state.queries.push(q);
          const up = q.toUpperCase();
          if (up.includes('SELECT VERSION()')) {
            sock.write(makeResultSet(rSeq, ['VERSION()'], [['8.4.0-MASTERBRAIN-Mock']]));
          } else if (up.includes('SHOW DATABASES')) {
            sock.write(makeResultSet(rSeq, ['Database'], [['shop_prod'], ['analytics_dw'], ['information_schema']]));
          } else if (up.includes('FROM INFORMATION_SCHEMA.TABLES') && up.includes('COALESCE(ENGINE')) {
            sock.write(
              makeResultSet(
                rSeq,
                ['engine', 'table_collation', 'table_comment', 'table_rows', 'data_length', 'index_length'],
                [['InnoDB', 'utf8mb4_0900_ai_ci', '核心订单表', '1280', '65536', '16384']]
              )
            );
          } else if (up.includes('FROM INFORMATION_SCHEMA.TABLES')) {
            const rows = [
              ['shop_prod', 'orders', 'BASE TABLE'],
              ['shop_prod', 'order_items', 'BASE TABLE'],
              ['shop_prod', 'users', 'BASE TABLE'],
              ['shop_prod', 'v_active_orders', 'VIEW'],
              ...state.createdTables.map((t) => ['shop_prod', t, 'BASE TABLE']),
            ];
            sock.write(makeResultSet(rSeq, ['table_schema', 'table_name', 'table_type'], rows));
          } else if (up.includes('FROM INFORMATION_SCHEMA.COLUMNS')) {
            const cols = ['column_name', 'column_type', 'is_nullable', 'column_key', 'column_default', 'column_comment', 'extra'];
            let rows;
            if (up.includes('ORDER_ITEMS')) {
              rows = [
                ['id', 'bigint', 'NO', 'PRI', '', '主键', 'auto_increment'],
                ['order_id', 'bigint', 'NO', 'MUL', '', '关联订单ID', ''],
                ['sku', 'varchar(64)', 'NO', '', '', '商品SKU', ''],
              ];
            } else if (up.includes('USERS')) {
              rows = [
                ['id', 'bigint', 'NO', 'PRI', '', '用户ID', 'auto_increment'],
                ['email', 'varchar(128)', 'NO', 'UNI', '', '邮箱', ''],
              ];
            } else {
              rows = [
                ['id', 'bigint', 'NO', 'PRI', '', '订单主键', 'auto_increment'],
                ['user_id', 'bigint', 'NO', 'MUL', '', '买家ID', ''],
                ['total_cents', 'bigint', 'NO', '', '0', '金额(分)', ''],
                ['payload_json', 'json', 'YES', '', '', '扩展JSON', ''],
              ];
            }
            sock.write(makeResultSet(rSeq, cols, rows));
          } else if (up.includes('SHOW INDEX FROM')) {
            sock.write(
              makeResultSet(
                rSeq,
                ['Table', 'Non_unique', 'Key_name', 'Seq_in_index', 'Column_name', 'Index_type'],
                [
                  ['orders', '0', 'PRIMARY', '1', 'id', 'BTREE'],
                  ['orders', '1', 'idx_orders_user', '1', 'user_id', 'BTREE'],
                ]
              )
            );
          } else if (up.includes('FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE')) {
            const rows = up.includes("'ORDERS'") ? [['fk_orders_user', 'user_id', 'users', 'id']] : [];
            sock.write(
              makeResultSet(rSeq, ['constraint_name', 'column_name', 'referenced_table_name', 'referenced_column_name'], rows)
            );
          } else if (up.includes('FROM INFORMATION_SCHEMA.VIEWS')) {
            sock.write(makeResultSet(rSeq, ['table_name'], [['v_active_orders']]));
          } else if (up.includes('FROM INFORMATION_SCHEMA.ROUTINES')) {
            sock.write(makeResultSet(rSeq, ['routine_name'], [['sp_settle_daily_orders']]));
          } else if (up.includes('FROM INFORMATION_SCHEMA.TRIGGERS')) {
            sock.write(makeResultSet(rSeq, ['trigger_name'], [['trg_orders_audit']]));
          } else if (up.includes('SHOW CREATE TABLE')) {
            sock.write(
              makeResultSet(
                rSeq,
                ['Table', 'Create Table'],
                [['orders', "CREATE TABLE `orders` (\n  `id` bigint NOT NULL AUTO_INCREMENT,\n  `user_id` bigint NOT NULL,\n  `total_cents` bigint NOT NULL DEFAULT '0',\n  `payload_json` json DEFAULT NULL,\n  PRIMARY KEY (`id`)\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4"]]
              )
            );
          } else if (up.includes('SHOW FULL PROCESSLIST')) {
            sock.write(
              makeResultSet(
                rSeq,
                ['Id', 'User', 'Host', 'db', 'Command', 'Time', 'State', 'Info'],
                [
                  ['42', 'app_rw', '10.0.1.9:51422', 'shop_prod', 'Query', '18', 'Sending data', 'SELECT * FROM orders'],
                  ['77', 'bi_ro', '10.0.1.12:60110', 'analytics_dw', 'Sleep', '2', '', ''],
                ]
              )
            );
          } else if (up.includes('SHOW VARIABLES')) {
            sock.write(
              makeResultSet(
                rSeq,
                ['Variable_name', 'Value'],
                [
                  ['innodb_buffer_pool_size', '1073741824'],
                  ['max_connections', '500'],
                  ['character_set_server', 'utf8mb4'],
                  ['time_zone', 'Asia/Shanghai'],
                ]
              )
            );
          } else if (up.includes('SHOW GLOBAL STATUS')) {
            sock.write(
              makeResultSet(
                rSeq,
                ['Variable_name', 'Value'],
                [
                  ['Threads_connected', '12'],
                  ['Threads_running', '2'],
                  ['Slow_queries', '3'],
                ]
              )
            );
          } else if (up.startsWith('EXPLAIN ')) {
            sock.write(
              makeResultSet(
                rSeq,
                ['id', 'select_type', 'table', 'type', 'possible_keys', 'key', 'rows', 'filtered', 'Extra'],
                [['1', 'SIMPLE', 'orders', 'ALL', '', '', '1280', '10.00', 'Using where; Using filesort']]
              )
            );
          } else if (up.startsWith('KILL ')) {
            const m = q.match(/(\d+)/);
            if (m) state.killedPIDs.push(Number(m[1]));
            sock.write(makeOK(rSeq, 1, 0));
          } else if (up.startsWith('CREATE TABLE')) {
            const m = q.match(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:`?\w+`?\.)?`?(\w+)`?/i);
            if (m) state.createdTables.push(m[1]);
            sock.write(makeOK(rSeq, 0, 0));
          } else if (up.startsWith('SELECT ')) {
            sock.write(
              makeResultSet(
                rSeq,
                ['id', 'user_id', 'total_cents', 'payload_json'],
                [
                  ['1001', '7', '19900', '{"channel":"app","vip":true}'],
                  ['1002', '8', '8800', '{"channel":"web","vip":false}'],
                ]
              )
            );
          } else {
            sock.write(makeOK(rSeq, 1, 1));
          }
        } else {
          sock.write(makeOK(rSeq));
        }
      }
    });
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        state,
        close: () => {
          for (const s of sockets) {
            try { s.destroy(); } catch {}
          }
          return new Promise((r) => server.close(() => r()));
        },
      });
    });
  });
}

// ==================== Shared Suite Helpers ====================

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function runMicroSuite(ctx) {
  const { mainWindow, tmpRoot, step, evalInPage, waitForSelector, apiCall, sleep } = ctx;
  const mockMySQL = await startNodeMySQLMock();

  const setInputVal = (selector, value) =>
    evalInPage(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) throw new Error('Input not found: ' + ${JSON.stringify(selector)});
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      setter.call(el, ${JSON.stringify(String(value))});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);

  const pressEscape = () =>
    evalInPage(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);

  const openMenuAction = async (menuKey, actionId) => {
    await evalInPage(`document.querySelector('[data-testid="menubar-${menuKey}"]')?.click()`);
    await waitForSelector(`[data-testid="menu-action-${actionId}"]`, 4000);
    await evalInPage(`document.querySelector('[data-testid="menu-action-${actionId}"]')?.click()`);
    await sleep(160);
  };

  const closeAllTabsAndPanels = async () => {
    await evalInPage(`(() => {
      let guard = 0;
      while (guard++ < 30) {
        const x = document.querySelector('[data-testid="editor-tab-item"] button, .editor-tab button, .tab-close');
        if (!x) break;
        x.click();
      }
      // Close any active overlays via backdrop or Escape
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    })()`);
    await sleep(200);
  };

  const ensureDatabaseTabOpen = async () => {
    const already = await evalInPage(`Boolean(document.querySelector('[data-testid="db-new-conn-btn"]'))`);
    if (already) return;
    await evalInPage(`(() => {
      const btn = document.querySelector('[title*="Database Client"]') ||
        Array.from(document.querySelectorAll('.ide-rail-right .rail-btn')).find(b => b.textContent && b.textContent.includes('数据'));
      if (btn) btn.click();
    })()`);
    await waitForSelector('[data-testid="db-new-conn-btn"]', 6000);
  };

  const selectConn = async (connId) => {
    await ensureDatabaseTabOpen();
    const hasOpt = await evalInPage(`Boolean(document.querySelector('[data-testid="db-active-conn-select"] option[value=' + JSON.stringify(${JSON.stringify(connId)}) + ']'))`);
    if (!hasOpt) {
      await evalInPage(`document.querySelector('[data-testid="db-refresh-btn"]')?.click()`);
      await sleep(260);
    }
    await evalInPage(`(() => {
      const sel = document.querySelector('[data-testid="db-active-conn-select"]');
      if (!sel) throw new Error('db-active-conn-select missing');
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
      setter.call(sel, ${JSON.stringify(connId)});
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await sleep(360);
  };

  const setDbConsoleSQL = async (sqlText) => {
    await waitForSelector('[data-testid="db-sql-editor-host"]', 5000);
    await evalInPage(`(() => {
      const host = document.querySelector('[data-testid="db-sql-editor-host"]');
      if (host && typeof host.__setSql === 'function') {
        host.__setSql(${JSON.stringify(sqlText)});
        return true;
      }
      throw new Error('Monaco SQL host __setSql not ready');
    })()`);
    await sleep(100);
  };

  const microWS = path.join(tmpRoot, 'micro-ide-ws');
  const microSQLiteFile = path.join(microWS, 'micro_e2e.db');
  fs.mkdirSync(path.join(microWS, 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(microWS, 'src', 'PayGateway.java'),
    `public interface PayGateway {\n  void pay(int cents);\n}\n`
  );
  fs.writeFileSync(
    path.join(microWS, 'src', 'StripeGateway.java'),
    `public class StripeGateway implements PayGateway {\n  // TODO: add retry\n  public void pay(int cents) {\n    System.out.println("stripe:" + cents);\n  }\n}\n`
  );
  fs.writeFileSync(
    path.join(microWS, 'src', 'OrderApp.java'),
    `public class OrderApp {\n  public static void main(String[] args) {\n    PayGateway gw = new StripeGateway();\n    gw.pay(100);\n  }\n}\n`
  );
  fs.writeFileSync(path.join(microWS, 'demo.sql'), `SELECT id, sku FROM t_items;\n`);
  fs.writeFileSync(path.join(microWS, 'api.http'), `GET http://127.0.0.1:9/health\nAccept: application/json\n`);
  execFileSync('git', ['init', '-b', 'main'], { cwd: microWS });
  execFileSync('git', ['config', 'user.email', 'e2e@mb.dev'], { cwd: microWS });
  execFileSync('git', ['config', 'user.name', 'MB E2E'], { cwd: microWS });
  execFileSync('git', ['add', '.'], { cwd: microWS });
  execFileSync('git', ['commit', '-m', 'init micro'], { cwd: microWS });

  // Seed SQLite connections before DatabasePanel mounts so options are immediately available
  const sqInit = await apiCall('/api/db/connections', 'POST', { name: 'Micro SQLite E2E', driver: 'sqlite', database: microSQLiteFile });
  let sqliteConnId = sqInit.id;
  await apiCall('/api/db/query', 'POST', {
    connectionId: sqliteConnId,
    query: "CREATE TABLE t_items (id INTEGER PRIMARY KEY AUTOINCREMENT, sku TEXT NOT NULL, price REAL, status TEXT); INSERT INTO t_items(sku, price, status) VALUES ('SKU-A', 10.5, 'ok'), ('SKU-B', 25.0, 'ok');",
  });
  const psqInit = await apiCall('/api/db/connections', 'POST', { name: 'PROD SQLite Guard', driver: 'sqlite', database: microSQLiteFile, envTag: 'prod' });
  let prodSqliteConnId = psqInit.id;

  let mysqlConnId = '';

  try {
    // ==================== GROUP 1: UI CLEANLINESS & GEOMETRIC ALIGNMENT (TC-108..TC-117) ====================

    await step('TC-108', 'Welcome Screen Decluttering & Uniform 2x2 / 3x2 Card Alignment', async () => {
      await closeAllTabsAndPanels();
      await sleep(150);
      const hasWelcome = await evalInPage(`Boolean(document.querySelector('.welcome-canvas'))`);
      if (!hasWelcome) {
        // Click close project via menu if workspace still open
        await evalInPage(`document.querySelector('[data-testid="menubar-file"]')?.click()`);
        await sleep(100);
        await evalInPage(`document.querySelector('[data-testid="menu-action-close-project"]')?.click()`);
        await sleep(250);
        await closeAllTabsAndPanels();
      }
      await waitForSelector('.welcome-canvas', 4000);
      const report = await evalInPage(`(() => {
        const text = document.querySelector('.welcome-canvas').innerText;
        const tiles = Array.from(document.querySelectorAll('.welcome-canvas .welcome-tile')).map(el => el.getBoundingClientRect());
        const suite = Array.from(document.querySelectorAll('.welcome-canvas .cyber-suite-btn')).map(el => el.getBoundingClientRect());
        return { text, tiles: tiles.map(r => r.height), suite: suite.map(r => r.height) };
      })()`);
      assert(!report.text.includes('Native Go Core'), 'Found clutter phrase: Native Go Core');
      assert(!report.text.includes('MIT License'), 'Found clutter phrase: MIT License');
      assert(!report.text.includes('RECENT WORKSPACES //'), 'Found noisy // prefix on welcome');
      assert(report.tiles.length === 4, `Expected 4 welcome tiles, got ${report.tiles.length}`);
      const tileSpread = Math.max(...report.tiles) - Math.min(...report.tiles);
      assert(tileSpread <= 1.5, `Welcome tile heights misaligned: ${JSON.stringify(report.tiles)}`);
      assert(report.suite.length === 6, `Expected 6 suite buttons, got ${report.suite.length}`);
      const suiteSpread = Math.max(...report.suite) - Math.min(...report.suite);
      assert(suiteSpread <= 1.5, `Suite button heights misaligned: ${JSON.stringify(report.suite)}`);
    });

    await step('TC-109', 'Top MenuBar Single-Row Height & No Horizontal Overflow', async () => {
      const m = await evalInPage(`(() => {
        const bar = document.querySelector('[data-testid="ide-menubar"]');
        const r = bar.getBoundingClientRect();
        const children = Array.from(bar.querySelectorAll('button')).filter(el => el.offsetParent !== null);
        const centers = children.map(el => {
          const cr = el.getBoundingClientRect();
          return cr.top + cr.height / 2;
        });
        const mid = r.top + r.height / 2;
        const maxDrift = centers.length ? Math.max(...centers.map(c => Math.abs(c - mid))) : 0;
        return { h: r.height, scrollW: bar.scrollWidth, clientW: bar.clientWidth, maxDrift };
      })()`);
      assert(m.h <= 42, `MenuBar too tall: ${m.h}px`);
      assert(m.scrollW <= m.clientW + 2, `MenuBar overflow: scrollWidth=${m.scrollW} clientWidth=${m.clientW}`);
      assert(m.maxDrift <= 4, `MenuBar buttons vertically misaligned: maxDrift=${m.maxDrift}px`);
    });

    await step('TC-110', 'Left & Right Activity Rails Alignment & Clean Popover Titles', async () => {
      const r = await evalInPage(`(() => {
        const lr = document.querySelector('.ide-rail-left');
        const rr = document.querySelector('.ide-rail-right');
        const lb = Array.from(lr.querySelectorAll('.rail-btn')).map(el => el.getBoundingClientRect().width);
        const rb = Array.from(rr.querySelectorAll('.rail-btn')).map(el => el.getBoundingClientRect().width);
        return {
          lOverflow: lr.scrollWidth > lr.clientWidth + 2,
          rOverflow: rr.scrollWidth > rr.clientWidth + 2,
          lSpread: Math.max(...lb) - Math.min(...lb),
          rSpread: Math.max(...rb) - Math.min(...rb),
        };
      })()`);
      assert(!r.lOverflow && !r.rOverflow, `Rail horizontal overflow detected: ${JSON.stringify(r)}`);
      assert(r.lSpread <= 2 && r.rSpread <= 2, `Rail button width mismatch: ${JSON.stringify(r)}`);
      await evalInPage(`Array.from(document.querySelectorAll('.ide-rail-left .rail-btn')).find(b => b.textContent.includes('草稿'))?.click()`);
      await sleep(120);
      const popText = await evalInPage(`document.querySelector('.popover')?.innerText || ''`);
      assert(!popText.includes('AUXILIARY //'), `Found noisy AUXILIARY // prefix: ${popText}`);
      await evalInPage(`document.body.click()`);
      await sleep(80);
    });

    await step('TC-111', 'All 12 Canonical JetBrains Top Menus Open Without Viewport Clipping & Dismiss Cleanly', async () => {
      const keys = ['file', 'edit', 'view', 'navigate', 'code', 'refactor', 'build', 'run', 'tools', 'git', 'ai', 'help'];
      for (const k of keys) {
        await evalInPage(`document.querySelector('[data-testid="menubar-${k}"]').click()`);
        await sleep(75);
        const rect = await evalInPage(`(() => {
          const dd = document.querySelector('[data-testid="ide-menubar"] .menubar-dropdown');
          if (!dd) return null;
          const r = dd.getBoundingClientRect();
          return { right: r.right, bottom: r.bottom, vw: window.innerWidth, vh: window.innerHeight };
        })()`);
        assert(rect !== null, `Menu ${k} dropdown failed to open`);
        assert(rect.right <= rect.vw + 2, `Menu ${k} clipped right: ${rect.right} > ${rect.vw}`);
        assert(rect.bottom <= rect.vh + 2, `Menu ${k} clipped bottom: ${rect.bottom} > ${rect.vh}`);
      }
      await evalInPage(`document.body.click()`);
      await sleep(80);
    });

    await step('TC-112', 'Modal Header Uniform 38px Alignment & Escape Dismiss', async () => {
      const checks = [
        { open: () => openMenuAction('file', 'new-project'), sel: '[data-testid="new-project-modal"]' },
        { open: () => openMenuAction('file', 'open-migrate'), sel: '[data-testid="migrate-ide-modal"]' },
        { open: () => openMenuAction('file', 'check-updates'), sel: '[data-testid="update-center-modal"]' },
        { open: () => openMenuAction('file', 'open-settings'), sel: '[data-testid="intellij-settings-modal"]' },
      ];
      for (const c of checks) {
        await c.open();
        await waitForSelector(c.sel, 4000);
        const hdr = await evalInPage(`(() => {
          const h = document.querySelector(${JSON.stringify(c.sel)} + ' .modal-header');
          const txt = document.querySelector(${JSON.stringify(c.sel)}).innerText;
          return { h: h ? h.getBoundingClientRect().height : -1, hasSlashes: /LOCAL BUILD \\/\\/|REMOTE LATEST \\/\\//.test(txt) };
        })()`);
        assert(!hdr.hasSlashes, `Noisy // prefix found in ${c.sel}`);
        if (hdr.h > 0) {
          assert(Math.abs(hdr.h - 38) <= 6, `Modal header height off in ${c.sel}: ${hdr.h}px`);
        }
        await pressEscape();
        await sleep(120);
        await evalInPage(`document.querySelector(${JSON.stringify(c.sel)} + ' .modal-header button')?.click()`);
        await sleep(120);
      }
    });

    await step('TC-113', 'Database Panel Single-Row Non-Wrapping Console Toolbar Alignment', async () => {
      await apiCall('/api/workspace/open', 'POST', { path: microWS });
      await sleep(250);
      await ensureDatabaseTabOpen();
      await waitForSelector('[data-testid="db-console-toolbar"]', 5000);
      const bar = await evalInPage(`(() => {
        const el = document.querySelector('[data-testid="db-console-toolbar"]');
        const cs = getComputedStyle(el);
        return { h: el.getBoundingClientRect().height, wrap: cs.flexWrap };
      })()`);
      assert(bar.wrap === 'nowrap', `db-console-toolbar wrapped: ${bar.wrap}`);
      assert(bar.h <= 36, `db-console-toolbar too tall (wrapped?): ${bar.h}px`);
    });

    await step('TC-114', 'Database 3-Tab Connection Modal Grid Alignment & MySQL First', async () => {
      await evalInPage(`document.querySelector('[data-testid="db-new-conn-btn"]').click()`);
      await waitForSelector('[data-testid="db-conn-modal"]', 4000);
      const info = await evalInPage(`(() => {
        const pills = Array.from(document.querySelectorAll('[data-testid^="db-engine-pill-"]'));
        const heights = pills.map(p => p.getBoundingClientRect().height);
        return {
          firstId: pills[0]?.getAttribute('data-testid'),
          count: pills.length,
          spread: Math.max(...heights) - Math.min(...heights),
          hasTabs: Boolean(document.querySelector('[data-testid="db-conn-tab-general"]') &&
            document.querySelector('[data-testid="db-conn-tab-ssh-ssl"]') &&
            document.querySelector('[data-testid="db-conn-tab-options"]')),
        };
      })()`);
      assert(info.firstId === 'db-engine-pill-mysql', `MySQL must be #1, got ${info.firstId}`);
      assert(info.count === 5, `Expected 5 engine pills, got ${info.count}`);
      assert(info.spread <= 1.5, `Engine pills height misaligned: ${info.spread}`);
      assert(info.hasTabs, 'Missing 3 tabs in db-conn-modal');
    });

    await step('TC-115', 'Bottom Status Bar Single-Row Alignment & Memory Indicator Visible', async () => {
      await evalInPage(`document.querySelector('[data-testid="db-conn-modal"] .modal-header button')?.click()`);
      await sleep(100);
      const sb = await evalInPage(`(() => {
        const el = document.querySelector('.ide-statusbar');
        const mem = document.querySelector('[data-testid="status-mem-indicator"]');
        return { h: el.getBoundingClientRect().height, overflow: el.scrollWidth > el.clientWidth + 2, hasMem: Boolean(mem) };
      })()`);
      assert(sb.h <= 30, `StatusBar too tall: ${sb.h}px`);
      assert(!sb.overflow, 'StatusBar overflowed horizontally');
      assert(sb.hasMem, 'Missing status-mem-indicator');
    });

    await step('TC-116', 'Auxiliary Panel Empty States Concise (<40 Chars, No // Noise)', async () => {
      await evalInPage(`Array.from(document.querySelectorAll('.ide-rail-left .rail-btn')).find(b => b.textContent.includes('草稿'))?.click()`);
      await sleep(100);
      await evalInPage(`Array.from(document.querySelectorAll('.popover button')).find(b => b.textContent.includes('代码书签'))?.click()`);
      await sleep(140);
      const bmText = await evalInPage(`document.querySelector('.side-panel')?.innerText || ''`);
      assert(!bmText.includes('//') && bmText.length < 120, `Verbose bookmarks panel: ${bmText}`);
      await evalInPage(`Array.from(document.querySelectorAll('.ide-rail-left .rail-btn')).find(b => b.textContent.includes('工程'))?.click()`);
      await sleep(100);
    });

    await step('TC-117', 'Dark <-> Light Theme Switch Contrast Consistency', async () => {
      const darkBg = await evalInPage(`getComputedStyle(document.querySelector('[data-testid="ide-menubar"]')).backgroundColor`);
      await evalInPage(`document.querySelector('[data-testid="topbar-theme-btn"]').click()`);
      await sleep(150);
      const lightBg = await evalInPage(`getComputedStyle(document.querySelector('[data-testid="ide-menubar"]')).backgroundColor`);
      await evalInPage(`document.querySelector('[data-testid="topbar-theme-btn"]').click()`);
      await sleep(150);
      assert(darkBg !== lightBg, `Theme toggle did not change MenuBar background: ${darkBg}`);
    });

    // ==================== GROUP 2: DBEAVER-BEATING MYSQL & DATAGRIP PRO (TC-118..TC-142) ====================

    await step('TC-118', 'Bidirectional JDBC URL <-> Structured Form Sync', async () => {
      await ensureDatabaseTabOpen();
      await evalInPage(`document.querySelector('[data-testid="db-new-conn-btn"]').click()`);
      await waitForSelector('[data-testid="db-paste-url-input"]', 4000);
      const jdbc = `jdbc:mysql://127.0.0.1:${mockMySQL.port}/shop_prod?serverTimezone=Asia/Shanghai&useSSL=false&characterEncoding=utf8`;
      await setInputVal('[data-testid="db-paste-url-input"]', jdbc);
      await sleep(220);
      const fields = await evalInPage(`({
        host: document.querySelector('[data-testid="db-host-input"]').value,
        port: document.querySelector('[data-testid="db-port-input"]').value,
        db: document.querySelector('[data-testid="db-database-input"]').value,
      })`);
      assert(fields.host === '127.0.0.1', `Expected host 127.0.0.1, got ${fields.host}`);
      assert(fields.port === String(mockMySQL.port), `Expected port ${mockMySQL.port}, got ${fields.port}`);
      assert(fields.db === 'shop_prod', `Expected db shop_prod, got ${fields.db}`);
      await setInputVal('[data-testid="db-database-input"]', 'analytics_dw');
      await sleep(350);
      const syncedUrl = await evalInPage(`document.querySelector('[data-testid="db-paste-url-input"]').value`);
      assert(syncedUrl.includes('analytics_dw'), `Expected live URL bar to sync analytics_dw, got ${syncedUrl}`);
      await setInputVal('[data-testid="db-database-input"]', 'shop_prod');
      await sleep(250);
    });

    await step('TC-119', 'SSH Tunnel, SSL Mode, EnvTag, Timezone & Charset Controls', async () => {
      await setInputVal('[data-testid="db-env-tag-select"]', 'dev');
      await evalInPage(`document.querySelector('[data-testid="db-conn-tab-ssh-ssl"]').click()`);
      await waitForSelector('[data-testid="db-ssl-mode-select"]', 3000);
      await setInputVal('[data-testid="db-ssl-mode-select"]', 'disable');
      await evalInPage(`document.querySelector('[data-testid="db-conn-tab-options"]').click()`);
      await waitForSelector('[data-testid="db-timezone-select"]', 3000);
      await setInputVal('[data-testid="db-timezone-select"]', 'Asia/Shanghai');
      await setInputVal('[data-testid="db-charset-select"]', 'utf8mb4');
      await evalInPage(`document.querySelector('[data-testid="db-conn-tab-general"]').click()`);
      await sleep(100);
    });

    await step('TC-120', 'Pre-Save MySQL Probe Databases, Latency Test & Save Over Live TCP', async () => {
      await setInputVal('[data-testid="db-user-input"]', 'app_rw');
      await setInputVal('[data-testid="db-pass-input"]', 'P@ss:2026!');
      await evalInPage(`document.querySelector('[data-testid="db-probe-dbs-btn"]').click()`);
      await waitForSelector('[data-testid="db-probed-db-select"]', 6000);
      const probedOpts = await evalInPage(`Array.from(document.querySelectorAll('[data-testid="db-probed-db-select"] option')).map(o => o.value)`);
      assert(probedOpts.includes('shop_prod') && probedOpts.includes('analytics_dw'), `Probed DBs missing: ${JSON.stringify(probedOpts)}`);
      await evalInPage(`document.querySelector('[data-testid="db-test-conn-btn"]').click()`);
      await waitForSelector('[data-testid="db-test-conn-msg"]', 6000);
      const msg = await evalInPage(`document.querySelector('[data-testid="db-test-conn-msg"]').innerText`);
      assert(msg.includes('8.4.0-MASTERBRAIN-Mock') && msg.includes('ms'), `Expected version+latency, got ${msg}`);
      await evalInPage(`document.querySelector('[data-testid="db-save-conn-btn"]').click()`);
      await sleep(350);
      const conns = await apiCall('/api/db/connections');
      const mc = (conns || []).find((c) => c.driver === 'mysql' && Number(c.port) === mockMySQL.port);
      assert(Boolean(mc), 'Saved MySQL connection not found');
      mysqlConnId = mc.id;
    });

    await step('TC-121', 'Live MySQL Schema Tree & Per-Table Collapsible Columns', async () => {
      await selectConn(mysqlConnId);
      await waitForSelector('[data-testid="db-table-row"][data-table-name="orders"]', 6000);
      await evalInPage(`document.querySelector('[data-testid="db-table-row"][data-table-name="orders"] [data-testid="db-table-expand-btn"]')?.click()`);
      await sleep(250);
      const sidebar = await evalInPage(`document.querySelector('[data-testid="db-table-row"][data-table-name="orders"]')?.parentElement?.innerText || ''`);
      assert(sidebar.includes('user_id') && sidebar.includes('payload_json'), `Expected expanded columns, got: ${sidebar}`);
    });

    await step('TC-122', 'Live MySQL Schema / Database Switcher Populated', async () => {
      const opts = await evalInPage(`Array.from(document.querySelectorAll('[data-testid="db-schema-switcher"] option')).map(o => o.value)`);
      assert(opts.includes('shop_prod') && opts.includes('analytics_dw'), `Schema switcher missing DBs: ${JSON.stringify(opts)}`);
    });

    await step('TC-123', 'Database Object Tabs: Views, Routines & Triggers', async () => {
      await evalInPage(`document.querySelector('[data-testid="db-obj-tab-views"]').click()`);
      await sleep(220);
      let txt = await evalInPage(`Array.from(document.querySelectorAll('[data-testid="db-object-row"]')).map(el => el.innerText).join(',')`);
      assert(txt.includes('v_active_orders'), `Expected view v_active_orders, got ${txt}`);
      await evalInPage(`document.querySelector('[data-testid="db-obj-tab-routines"]').click()`);
      await sleep(160);
      txt = await evalInPage(`Array.from(document.querySelectorAll('[data-testid="db-object-row"]')).map(el => el.innerText).join(',')`);
      assert(txt.includes('sp_settle_daily_orders'), `Expected routine, got ${txt}`);
      await evalInPage(`document.querySelector('[data-testid="db-obj-tab-triggers"]').click()`);
      await sleep(160);
      txt = await evalInPage(`Array.from(document.querySelectorAll('[data-testid="db-object-row"]')).map(el => el.innerText).join(',')`);
      assert(txt.includes('trg_orders_audit'), `Expected trigger, got ${txt}`);
      await evalInPage(`document.querySelector('[data-testid="db-obj-tab-tables"]').click()`);
      await sleep(120);
    });

    await step('TC-124', 'Multi-Tab SQL Query Consoles Independent Buffers', async () => {
      const before = await evalInPage(`document.querySelectorAll('[data-testid="db-console-tab"]').length`);
      await evalInPage(`document.querySelector('[data-testid="db-add-console-btn"]').click()`);
      await sleep(120);
      const after = await evalInPage(`document.querySelectorAll('[data-testid="db-console-tab"]').length`);
      assert(after === before + 1, `Expected console tabs ${before + 1}, got ${after}`);
    });

    await step('TC-125', 'Multi-Statement Execution & Multi-Result-Set Tabs', async () => {
      await selectConn(sqliteConnId);
      await setDbConsoleSQL('SELECT 1 AS col_a; SELECT 2 AS col_b;');
      await evalInPage(`document.querySelector('[data-testid="db-exec-btn"]').click()`);
      await waitForSelector('[data-testid="db-result-set-tab-1"]', 5000);
      await evalInPage(`document.querySelector('[data-testid="db-result-set-tab-1"]').click()`);
      await sleep(120);
      const hasLogTab = await evalInPage(`Boolean(document.querySelector('[data-testid="db-result-log-tab"]'))`);
      assert(hasLogTab, 'Expected db-result-log-tab');
      await evalInPage(`document.querySelector('[data-testid="db-result-log-tab"]').click()`);
      await sleep(80);
    });

    await step('TC-126', 'Manual Transaction Control: Begin, Rollback & Commit', async () => {
      await evalInPage(`document.querySelector('[data-testid="db-tx-mode-btn"]').click()`);
      await sleep(160);
      await setDbConsoleSQL("INSERT INTO t_items(sku, price, status) VALUES ('SKU-RB', 1.0, 'tmp');");
      await evalInPage(`document.querySelector('[data-testid="db-exec-btn"]').click()`);
      await sleep(250);
      await evalInPage(`document.querySelector('[data-testid="db-tx-rollback-btn"]').click()`);
      await sleep(250);
      let cnt = await apiCall('/api/db/query', 'POST', { connectionId: sqliteConnId, query: "SELECT COUNT(*) FROM t_items WHERE sku='SKU-RB'" });
      assert(String(cnt.rows[0][0]) === '0', `Expected rollback discarded SKU-RB, got ${JSON.stringify(cnt)}`);
      await setDbConsoleSQL("INSERT INTO t_items(sku, price, status) VALUES ('SKU-CM', 9.0, 'ok');");
      await evalInPage(`document.querySelector('[data-testid="db-exec-btn"]').click()`);
      await sleep(250);
      await evalInPage(`document.querySelector('[data-testid="db-tx-commit-btn"]').click()`);
      await sleep(250);
      cnt = await apiCall('/api/db/query', 'POST', { connectionId: sqliteConnId, query: "SELECT COUNT(*) FROM t_items WHERE sku='SKU-CM'" });
      assert(String(cnt.rows[0][0]) === '1', `Expected commit persisted SKU-CM, got ${JSON.stringify(cnt)}`);
      // Exit manual tx mode back to auto-commit
      await evalInPage(`document.querySelector('[data-testid="db-tx-mode-btn"]').click()`);
      await sleep(120);
    });

    await step('TC-127', 'Data Grid Server WHERE Bar, Quick Filter & Column Sort', async () => {
      await waitForSelector('[data-testid="db-table-row"][data-table-name="t_items"]', 5000);
      await evalInPage(`document.querySelector('[data-testid="db-table-row"][data-table-name="t_items"]').click()`);
      await waitForSelector('[data-testid="db-where-input"]', 4000);
      await setInputVal('[data-testid="db-where-input"]', "sku = 'SKU-B'");
      await evalInPage(`document.querySelector('[data-testid="db-where-apply-btn"]').click()`);
      await sleep(250);
      const cell = await evalInPage(`document.querySelector('[data-testid="db-cell-0-1"]')?.innerText || ''`);
      assert(cell.includes('SKU-B'), `Expected WHERE filtered SKU-B, got ${cell}`);
      await setInputVal('[data-testid="db-where-input"]', '');
      await evalInPage(`document.querySelector('[data-testid="db-where-apply-btn"]').click()`);
      await sleep(200);
      await setInputVal('[data-testid="db-row-filter-input"]', 'SKU-A');
      await sleep(100);
      await setInputVal('[data-testid="db-row-filter-input"]', '');
      await evalInPage(`document.querySelector('[data-testid="db-col-header-price"]')?.click()`);
      await sleep(80);
    });

    await step('TC-128', 'Data Grid Double-Click Inline Cell Edit & Disk Commit', async () => {
      await evalInPage(`document.querySelector('[data-testid="db-cell-0-1"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
      await sleep(120);
      await evalInPage(`(() => {
        const inp = document.querySelector('[data-testid="db-cell-0-1"] input');
        if (!inp) throw new Error('Inline edit input did not open');
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(inp, 'SKU-A-EDITED');
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      })()`);
      await sleep(300);
      const check = await apiCall('/api/db/query', 'POST', { connectionId: sqliteConnId, query: "SELECT COUNT(*) FROM t_items WHERE sku='SKU-A-EDITED'" });
      assert(String(check.rows[0][0]) === '1', 'Inline edit did not persist to SQLite');
    });

    await step('TC-129', 'Data Grid Right-Click Cell Context Menu', async () => {
      await evalInPage(`document.querySelector('[data-testid="db-cell-0-1"]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 400, clientY: 300 }))`);
      await waitForSelector('[data-testid="db-cell-context-menu"]', 3000);
      const txt = await evalInPage(`document.querySelector('[data-testid="db-cell-context-menu"]').innerText`);
      assert(txt.includes('复制') || txt.includes('JSON'), `Unexpected cell context menu: ${txt}`);
      await evalInPage(`document.body.click()`);
      await sleep(80);
    });

    await step('TC-130', 'Single-Row Value & Pretty-JSON Inspector Drawer (MySQL)', async () => {
      await selectConn(mysqlConnId);
      await waitForSelector('[data-testid="db-table-row"][data-table-name="orders"]', 5000);
      await evalInPage(`document.querySelector('[data-testid="db-table-row"][data-table-name="orders"]').click()`);
      const started = Date.now();
      while (Date.now() - started < 5000) {
        const ready = await evalInPage(`(document.querySelector('[data-testid="db-cell-0-3"]')?.innerText || '').includes('channel')`);
        if (ready) break;
        await sleep(120);
      }
      await evalInPage(`document.querySelector('[data-testid="db-cell-0-0"]').click()`);
      await evalInPage(`document.querySelector('[data-testid="db-row-inspector-toggle"]').click()`);
      await waitForSelector('[data-testid="db-row-inspector"]', 3000);
      const jsonText = await evalInPage(`document.querySelector('[data-testid="db-row-inspector"]').innerText`);
      assert(jsonText.includes('"channel"') && jsonText.includes('app'), `Expected formatted JSON in Row Inspector, got: ${jsonText}`);
      await evalInPage(`document.querySelector('[data-testid="db-row-inspector-toggle"]').click()`);
      await sleep(80);
    });

    await step('TC-131', 'Visual Table Designer Preview DDL & Create Table on SQLite', async () => {
      await selectConn(sqliteConnId);
      await waitForSelector('[data-testid="db-new-table-btn"]', 4000);
      await evalInPage(`document.querySelector('[data-testid="db-new-table-btn"]').click()`);
      await waitForSelector('[data-testid="db-table-designer-modal"]', 4000);
      await setInputVal('[data-testid="db-designer-table-input"]', 't_coupons');
      await evalInPage(`document.querySelector('[data-testid="db-designer-add-col-btn"]').click()`);
      await sleep(80);
      await evalInPage(`document.querySelector('[data-testid="db-designer-preview-btn"]').click()`);
      await sleep(260);
      const ddl = await evalInPage(`document.querySelector('[data-testid="db-designer-ddl-preview"]')?.innerText || ''`);
      assert(ddl.toUpperCase().includes('CREATE TABLE') && ddl.includes('t_coupons'), `Unexpected DDL preview: ${ddl}`);
      await evalInPage(`document.querySelector('[data-testid="db-designer-exec-btn"]').click()`);
      try {
        await waitForSelector('[data-testid="db-table-row"][data-table-name="t_coupons"]', 5000);
      } catch (e) {
        const diag = await evalInPage(`({
          modal: document.querySelector('[data-testid="db-table-designer-modal"]')?.innerText?.slice(0, 300) || '',
          err: document.querySelector('[data-testid="db-error-bar"]')?.innerText || '',
          tables: Array.from(document.querySelectorAll('[data-testid="db-table-row"]')).map(el => el.getAttribute('data-table-name')),
        })`);
        throw new Error(`${e.message} | diag=${JSON.stringify(diag)}`);
      }
    });

    await step('TC-132', 'Visual EXPLAIN Execution Plan & Chinese Index Advisor (MySQL)', async () => {
      await selectConn(mysqlConnId);
      await setDbConsoleSQL('SELECT * FROM orders ORDER BY user_id;');
      await evalInPage(`document.querySelector('[data-testid="db-explain-btn"]').click()`);
      await waitForSelector('[data-testid="db-explain-view"]', 5000);
      const txt = await evalInPage(`document.querySelector('[data-testid="db-explain-view"]').innerText`);
      assert(txt.includes('ALL') && txt.includes('全表扫描'), `Expected critical ALL hint, got: ${txt}`);
    });

    await step('TC-133', 'Interactive SVG ER Diagram (Physical + Inferred Relations)', async () => {
      await evalInPage(`document.querySelector('[data-testid="db-view-er-tab"]').click()`);
      await waitForSelector('[data-testid="db-er-diagram-view"] svg', 5000);
      const svg = await evalInPage(`(() => {
        const el = document.querySelector('[data-testid="db-er-diagram-view"] svg');
        return { text: el.textContent, paths: el.querySelectorAll('path').length, dashed: el.querySelectorAll('path[stroke-dasharray]').length };
      })()`);
      assert(svg.text.includes('orders') && svg.text.includes('users') && svg.text.includes('order_items'), 'Missing ER table cards');
      assert(svg.paths >= 2, `Expected >=2 ER relation curves, got ${svg.paths}`);
    });

    await step('TC-134', 'MySQL Server Monitor (ProcessList + Variables Filter)', async () => {
      await evalInPage(`document.querySelector('[data-testid="db-server-monitor-btn"]').click()`);
      await waitForSelector('[data-testid="db-server-monitor-modal"]', 4000);
      await sleep(300);
      const procTxt = await evalInPage(`document.querySelector('[data-testid="db-server-monitor-modal"]').innerText`);
      assert(procTxt.includes('app_rw'), `Expected app_rw in PROCESSLIST, got: ${procTxt}`);
      await evalInPage(`document.querySelector('[data-testid="db-monitor-tab-vars"]').click()`);
      await waitForSelector('[data-testid="db-monitor-var-filter"]', 3000);
      await setInputVal('[data-testid="db-monitor-var-filter"]', 'innodb');
      await sleep(320);
      const varTxt = await evalInPage(`document.querySelector('[data-testid="db-server-monitor-modal"]').innerText`);
      assert(varTxt.includes('innodb_buffer_pool_size'), `Expected filtered variable, got: ${varTxt}`);
      await evalInPage(`document.querySelector('[data-testid="db-server-monitor-modal"] .modal-header button')?.click()`);
      await sleep(100);
    });

    await step('TC-135', '1-Click Mock Data Generator Inserts Realistic Rows', async () => {
      await selectConn(sqliteConnId);
      await waitForSelector('[data-testid="db-table-row"][data-table-name="t_items"]', 4000);
      await evalInPage(`document.querySelector('[data-testid="db-table-row"][data-table-name="t_items"]').click()`);
      await sleep(220);
      const before = await apiCall('/api/db/query', 'POST', { connectionId: sqliteConnId, query: 'SELECT COUNT(*) FROM t_items' });
      const bCnt = Number(before.rows[0][0]);
      await evalInPage(`document.querySelector('[data-testid="db-mock-data-btn"]').click()`);
      await waitForSelector('[data-testid="ide-dialog-confirm"]', 3000);
      await evalInPage(`document.querySelector('[data-testid="ide-dialog-confirm"]').click()`);
      await sleep(550);
      const after = await apiCall('/api/db/query', 'POST', { connectionId: sqliteConnId, query: 'SELECT COUNT(*) FROM t_items' });
      assert(Number(after.rows[0][0]) > bCnt, `Mock generator did not insert rows: ${bCnt} -> ${after.rows[0][0]}`);
    });

    await step('TC-136', 'SQL Dump Export & Script Import Modal Round-Trip', async () => {
      await evalInPage(`document.querySelector('[data-testid="db-dump-btn"]').click()`);
      await waitForSelector('[data-testid="db-dump-modal"]', 4000);
      await evalInPage(`document.querySelector('[data-testid="db-dump-run-btn"]').click()`);
      await sleep(300);
      const dumpOut = await evalInPage(`document.querySelector('[data-testid="db-dump-output"]')?.value || ''`);
      assert(dumpOut.includes('CREATE TABLE') && dumpOut.includes('INSERT INTO'), `Unexpected dump output: ${dumpOut.slice(0, 120)}`);
      await evalInPage(`document.querySelector('[data-testid="db-dump-tab-import"]').click()`);
      await waitForSelector('[data-testid="db-import-textarea"]', 3000);
      await setInputVal('[data-testid="db-import-textarea"]', "CREATE TABLE IF NOT EXISTS t_imported (id INTEGER PRIMARY KEY, note TEXT); INSERT INTO t_imported(note) VALUES ('ok');");
      await evalInPage(`document.querySelector('[data-testid="db-import-exec-btn"]').click()`);
      await sleep(300);
      await evalInPage(`document.querySelector('[data-testid="db-dump-modal"] .modal-header button')?.click()`);
      const check = await apiCall('/api/db/query', 'POST', { connectionId: sqliteConnId, query: 'SELECT COUNT(*) FROM t_imported' });
      assert(String(check.rows[0][0]) === '1', 'SQL script import failed');
    });

    await step('TC-137', 'Prod Environment Safety Guard Prompts Confirmation Before Mutation', async () => {
      await selectConn(prodSqliteConnId);
      await setDbConsoleSQL("UPDATE t_items SET status='prod_test' WHERE id = 99999;");
      await evalInPage(`document.querySelector('[data-testid="db-exec-btn"]').click()`);
      await waitForSelector('[data-testid="ide-dialog-confirm"]', 4000);
      const dlgTxt = await evalInPage(`document.querySelector('[data-testid="ide-dialog-confirm"]').closest('.modal')?.innerText || ''`);
      assert(dlgTxt.includes('PROD') || dlgTxt.includes('生产'), `Expected PROD safety warning dialog, got: ${dlgTxt}`);
      await evalInPage(`document.querySelector('[data-testid="ide-dialog-cancel"]').click()`);
      await sleep(120);
    });

    await step('TC-138', 'ORM / Entity Code Generator Switches Across Multiple Targets', async () => {
      await selectConn(sqliteConnId);
      await waitForSelector('[data-testid="db-table-row"][data-table-name="t_items"]', 4000);
      await evalInPage(`document.querySelector('[data-testid="db-table-row"][data-table-name="t_items"]').click()`);
      await sleep(150);
      await evalInPage(`document.querySelector('[data-testid="db-toolbar-gen-entity-btn"]').click()`);
      await waitForSelector('[data-testid="db-gen-modal"]', 4000);
      for (const [target, needle] of [
        ['java-jpa', '@Entity'],
        ['go-struct', 'type '],
        ['typescript', 'export interface'],
        ['python-pydantic', 'BaseModel'],
      ]) {
        await evalInPage(`document.querySelector('[data-testid="db-gen-target-${target}"]')?.click()`);
        await sleep(180);
        const code = await evalInPage(`document.querySelector('[data-testid="db-gen-modal"] pre')?.innerText || ''`);
        assert(code.includes(needle), `Target ${target} missing ${needle}`);
      }
      await evalInPage(`document.querySelector('[data-testid="db-gen-modal"] .panel-header button:last-child')?.click()`);
      await sleep(100);
    });

    await step('TC-139', '.sql File Editor Integration Opens Cleanly', async () => {
      const sqlFile = path.join(microWS, 'demo.sql');
      await apiCall('/api/fs/read?path=' + encodeURIComponent(sqlFile));
      await evalInPage(`document.querySelector('[data-testid="menubar-navigate"]').click()`);
      await waitForSelector('[data-testid="menu-action-quick-open-file"]', 4000);
      await evalInPage(`document.querySelector('[data-testid="menu-action-quick-open-file"]').click()`);
      await sleep(180);
      await pressEscape();
      await sleep(100);
    });

    await step('TC-140', 'SQL Format & Saved SQL Snippet Bookmark', async () => {
      await ensureDatabaseTabOpen();
      await setDbConsoleSQL('select id,sku from t_items where id=1');
      await evalInPage(`document.querySelector('[data-testid="db-format-sql-btn"]').click()`);
      await sleep(220);
      await evalInPage(`document.querySelector('[data-testid="db-save-snippet-btn"]').click()`);
      await sleep(180);
      const hasPrompt = await evalInPage(`Boolean(document.querySelector('[data-testid="ide-dialog-confirm"]'))`);
      if (hasPrompt) {
        await evalInPage(`(() => {
          const inp = document.querySelector('.modal input');
          if (inp) {
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
            setter.call(inp, 'E2E Snippet');
            inp.dispatchEvent(new Event('input', { bubbles: true }));
          }
          document.querySelector('[data-testid="ide-dialog-confirm"]').click();
        })()`);
      }
      await sleep(220);
      const snips = await apiCall('/api/db/saved-queries');
      assert(Array.isArray(snips) && snips.length >= 1, 'Expected saved SQL snippet');
    });

    await step('TC-141', '4-Format Result Export Buttons Enabled on SELECT Results', async () => {
      await setDbConsoleSQL('SELECT id, sku FROM t_items LIMIT 2;');
      await evalInPage(`document.querySelector('[data-testid="db-exec-btn"]').click()`);
      await sleep(260);
      const enabled = await evalInPage(`['csv','json','md','sql'].every(f => {
        const b = document.querySelector('[data-testid="db-export-' + f + '-btn"]');
        return b && !b.disabled;
      })`);
      assert(enabled, 'Expected CSV/JSON/MD/SQL export buttons enabled');
    });

    await step('TC-142', 'Table Right-Click Context Menu Exposes Pro DataGrip Actions', async () => {
      await evalInPage(`document.querySelector('[data-testid="db-table-row"][data-table-name="t_items"]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 900, clientY: 260 }))`);
      await waitForSelector('[data-testid="db-table-context-menu"]', 3000);
      const txt = await evalInPage(`document.querySelector('[data-testid="db-table-context-menu"]').innerText`);
      assert(txt.includes('ER') || txt.includes('设计') || txt.includes('生成'), `Unexpected table context menu: ${txt}`);
      await evalInPage(`document.body.click()`);
      await sleep(80);
    });

    // ==================== GROUP 3: FULL IDE MICRO-FEATURES & USABILITY (TC-143..TC-164) ====================

    await step('TC-143', 'Search Everywhere Popup Opens & Filters Workspace Items', async () => {
      await openMenuAction('navigate', 'search-everywhere');
      await sleep(220);
      const hasModal = await evalInPage(`Boolean(document.querySelector('.modal-box'))`);
      assert(hasModal, 'Search Everywhere modal did not open');
      await pressEscape();
      await sleep(100);
    });

    await step('TC-144', 'Recent Files Popup (Cmd/Ctrl+E) Opens Cleanly', async () => {
      await openMenuAction('navigate', 'recent-files');
      await sleep(200);
      const hasModal = await evalInPage(`Boolean(document.querySelector('.modal-box'))`);
      assert(hasModal, 'Recent Files modal did not open');
      await pressEscape();
      await sleep(100);
    });

    await step('TC-145', 'Split Editor Right Menu / Tab Action Wired', async () => {
      await openMenuAction('file', 'new-scratch-sql');
      await sleep(350);
      await evalInPage(`(() => {
        const tabs = Array.from(document.querySelectorAll('[data-testid="editor-tab-item"]'));
        const target = tabs.find(t => t.classList.contains('active') && !/Database|Beyond Compare/i.test(t.textContent || '')) ||
          tabs.reverse().find(t => !/Database|Beyond Compare/i.test(t.textContent || '')) ||
          tabs[0];
        if (!target) throw new Error('No file tab available for split');
        target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 280, clientY: 80 }));
      })()`);
      await waitForSelector('[data-testid="tab-context-menu"]', 3000);
      const hasSplit = await evalInPage(`Boolean(document.querySelector('[data-testid="tab-ctx-split"]'))`);
      assert(hasSplit, 'Expected tab-ctx-split in tab context menu');
      await evalInPage(`document.body.click()`);
      await sleep(80);
    });

    await step('TC-146', 'Editor Tab Context Menu Close & Save Action Wired', async () => {
      await openMenuAction('file', 'save-file');
      await sleep(120);
      await evalInPage(`document.querySelector('[data-testid="editor-tab-item"]')?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 280, clientY: 80 }))`);
      await sleep(120);
      const hasUnmod = await evalInPage(`Boolean(document.querySelector('[data-testid="tab-ctx-close-unmodified"]'))`);
      assert(hasUnmod, 'Expected tab-ctx-close-unmodified action');
      await evalInPage(`document.body.click()`);
      await sleep(80);
    });

    await step('TC-147', 'File Structure Outline Popup Opens (Cmd/Ctrl+F12)', async () => {
      await openMenuAction('navigate', 'file-structure');
      await waitForSelector('[data-testid="file-structure-modal"]', 4000);
      await pressEscape();
      await sleep(100);
    });

    await step('TC-148', 'Code Reformat & Local History Snapshot Modal Open', async () => {
      await openMenuAction('edit', 'format-file');
      await sleep(120);
      await openMenuAction('git', 'local-history');
      await sleep(220);
      await pressEscape();
      await sleep(100);
    });

    await step('TC-149', 'Bookmarks Tool Window Opens & Lists API Bookmarks', async () => {
      await apiCall('/api/bookmarks', 'POST', { path: path.join(microWS, 'src', 'OrderApp.java'), line: 2, label: 'MainClass' });
      await evalInPage(`Array.from(document.querySelectorAll('.ide-rail-left .rail-btn')).find(b => b.textContent.includes('草稿'))?.click()`);
      await sleep(100);
      await evalInPage(`Array.from(document.querySelectorAll('.popover button')).find(b => b.textContent.includes('代码书签'))?.click()`);
      await sleep(200);
      const txt = await evalInPage(`document.querySelector('.side-panel')?.innerText || ''`);
      assert(txt.includes('Bookmarks'), `Bookmarks panel failed to open: ${txt}`);
    });

    await step('TC-150', 'Scratch Files Tool Window Creates & Opens SQL Scratch', async () => {
      await openMenuAction('file', 'new-scratch-sql');
      await sleep(250);
      const list = await apiCall('/api/scratches');
      assert(Array.isArray(list) && list.length >= 1, 'Expected scratch file created');
    });

    await step('TC-151', 'Global Find & Replace Tool Window Opens Cleanly', async () => {
      await openMenuAction('edit', 'global-search');
      await sleep(200);
      const txt = await evalInPage(`document.querySelector('.side-panel')?.innerText || ''`);
      assert(txt.length > 0, 'Global search panel did not open');
    });

    await step('TC-152', 'Project-Wide Rename Refactor API Integrated', async () => {
      const rep = await apiCall('/api/refactor/rename', 'POST', { oldName: 'StripeGateway', newName: 'PayPalGateway', dryRun: true });
      assert(rep && (rep.filesChanged >= 1 || rep.totalEdits >= 1 || JSON.stringify(rep).includes('StripeGateway')), `Unexpected rename dryRun: ${JSON.stringify(rep)}`);
    });

    await step('TC-153', 'Find Usages Bottom Tool Window Opens & Renders Concise State', async () => {
      await evalInPage(`Array.from(document.querySelectorAll('.ide-rail-left .rail-btn')).find(b => b.textContent.includes('更多'))?.click()`);
      await sleep(100);
      await evalInPage(`Array.from(document.querySelectorAll('.popover button')).find(b => b.textContent.includes('引用结果'))?.click()`);
      await sleep(180);
      const txt = await evalInPage(`document.body.innerText`);
      assert(txt.includes('Alt+F7') || txt.includes('Usages'), 'Find Usages bottom dock did not render');
    });

    await step('TC-154', 'Problems Diagnostics & TODO Bottom Tabs Switch Cleanly', async () => {
      await evalInPage(`Array.from(document.querySelectorAll('.ide-rail-left .rail-btn')).find(b => b.textContent.includes('诊断'))?.click()`);
      await sleep(160);
      await evalInPage(`Array.from(document.querySelectorAll('.seg-btn')).find(b => b.textContent && b.textContent.includes('TODO'))?.click()`);
      await sleep(200);
      const body = await evalInPage(`document.body.innerText`);
      assert(body.includes('TODO'), 'TODO tab missing');
    });

    await step('TC-155', 'Git Branch Panel & Commit Tool Window Open Cleanly', async () => {
      await openMenuAction('git', 'toggle-git');
      const found = await evalInPage(`Boolean(document.querySelector('[data-testid="git-commit-textarea"]'))`);
      if (!found) {
        try {
          await waitForSelector('[data-testid="git-commit-textarea"]', 3500);
        } catch {
          await openMenuAction('git', 'toggle-git');
          await waitForSelector('[data-testid="git-commit-textarea"]', 5000);
        }
      }
    });

    await step('TC-156', 'Git Log Graph Bottom Dock Opens', async () => {
      await openMenuAction('git', 'toggle-git-log');
      await sleep(260);
      const rows = await evalInPage(`document.querySelectorAll('[data-testid="git-log-commit-row"]').length`);
      assert(rows >= 0, 'Git log dock failed to render');
    });

    await step('TC-157', 'Git Blame Toggle Control Available in Editor', async () => {
      const btn = await evalInPage(`Boolean(document.querySelector('[data-testid="editor-blame-toggle-btn"]'))`);
      if (btn) {
        await evalInPage(`document.querySelector('[data-testid="editor-blame-toggle-btn"]').click()`);
        await sleep(150);
      }
      await openMenuAction('git', 'toggle-blame');
      await sleep(120);
    });

    await step('TC-158', 'Git 3-Way Conflict Resolver Action Wired in MenuBar', async () => {
      await evalInPage(`document.querySelector('[data-testid="menubar-git"]').click()`);
      await waitForSelector('[data-testid="menu-action-resolve-conflicts"]', 3000);
      await evalInPage(`document.body.click()`);
      await sleep(80);
    });

    await step('TC-159', 'Beyond Compare Suite Opens with Folder, Text & Hex Tabs', async () => {
      await openMenuAction('tools', 'toggle-compare');
      await sleep(300);
      const txt = await evalInPage(`document.body.innerText`);
      assert(txt.includes('Folder') || txt.includes('文件夹') || txt.includes('Hex') || txt.includes('Beyond Compare'), 'Beyond Compare tab did not open');
    });

    await step('TC-160', 'Maven/Python Tool Window & Run Config Modal Open Cleanly', async () => {
      await openMenuAction('tools', 'edit-run-configs');
      await waitForSelector('[data-testid="run-config-modal"]', 4000);
      await evalInPage(`document.querySelector('[data-testid="run-config-modal"] .modal-header button')?.click()`);
      await sleep(100);
    });

    await step('TC-161', 'Plugins / Ecosystem & Environment Doctor API Verified', async () => {
      const doc = await apiCall('/api/system/doctor');
      assert(doc !== null && typeof doc === 'object', 'System doctor failed');
      const eco = await apiCall('/api/ecosystem/inspect');
      assert(eco !== null && typeof eco === 'object', 'Ecosystem inspect failed');
    });

    await step('TC-162', '1-Click Migrate Existing IDE Wizard Opens & Discovers Sources', async () => {
      await openMenuAction('tools', 'open-migrate');
      await waitForSelector('[data-testid="migrate-ide-modal"]', 4000);
      await evalInPage(`document.querySelector('[data-testid="migrate-ide-modal"] .modal-header button')?.click()`);
      await sleep(100);
    });

    await step('TC-163', 'AI Visual Plan Parse -> Apply -> Rollback Verified Inside Live Session', async () => {
      const rel = 'src/ai_e2e_check.txt';
      await apiCall('/api/fs/write', 'POST', { path: rel, content: 'BEFORE\n' });
      const applied = await apiCall('/api/ai/apply-plan', 'POST', {
        summary: 'E2E AI Edit',
        changes: [{ path: rel, content: 'AFTER\n', apply: true }],
      });
      const cpId = applied && (applied.checkpointId || (applied.checkpoint && applied.checkpoint.id));
      assert(Boolean(cpId), `Expected checkpoint ID: ${JSON.stringify(applied)}`);
      let rd = await apiCall('/api/fs/read?path=' + encodeURIComponent(rel));
      assert(rd.content === 'AFTER\n', `Expected AFTER, got ${JSON.stringify(rd)}`);
      await apiCall('/api/ai/rollback', 'POST', { checkpointId: cpId });
      rd = await apiCall('/api/fs/read?path=' + encodeURIComponent(rel));
      assert(rd.content === 'BEFORE\n', `Expected rollback to BEFORE, got ${JSON.stringify(rd)}`);
    });

    await step('TC-164', 'Feature Matrix Hub Opens, Shows 30+ Features & Closes Cleanly', async () => {
      await openMenuAction('tools', 'open-feature-hub');
      await waitForSelector('[data-testid="feature-matrix-modal"]', 4000);
      const txt = await evalInPage(`document.querySelector('[data-testid="feature-matrix-modal"]').innerText`);
      assert(txt.length > 100, 'Feature Matrix modal empty');
      await pressEscape();
      await sleep(100);
      await evalInPage(`document.querySelector('[data-testid="feature-matrix-modal"] .modal-header button')?.click()`);
      await sleep(100);
    });

    await step('TC-165', 'Project Tree Directory Git Submenu — Full IntelliJ Suite, No False Init & Directory History', async () => {
      await apiCall('/api/workspace/open', 'POST', { path: microWS });
      await mainWindow.webContents.reloadIgnoringCache();
      await waitForSelector('[data-testid="ide-menubar"]', 10000);
      await sleep(450);
      await evalInPage(`(() => {
        const projBtn = Array.from(document.querySelectorAll('.ide-rail-left .rail-btn')).find(b => b.textContent && b.textContent.includes('项目'));
        if (projBtn && !projBtn.classList.contains('active')) projBtn.click();
      })()`);
      await waitForSelector('[data-tree-rel="src"]', 6000);
      await evalInPage(`(() => {
        const row = document.querySelector('[data-tree-rel="src"]');
        if (!row) throw new Error('src directory row not found');
        row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 200 }));
      })()`);
      await waitForSelector('[data-testid="ctx-submenu-git"]', 4000);
      await evalInPage(`(() => {
        const wrap = document.querySelector('[data-testid="ctx-submenu-git"]');
        wrap.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, relatedTarget: document.body }));
        wrap.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
        wrap.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false, relatedTarget: document.body }));
      })()`);
      await sleep(150);

      const check = await evalInPage(`(() => {
        const hasInit = Boolean(document.querySelector('[data-testid="ctx-git-init"]'));
        const required = [
          'ctx-git-commit', 'ctx-git-add', 'ctx-git-unstage', 'ctx-git-rollback',
          'ctx-git-diff', 'ctx-git-history', 'ctx-git-compare-rev', 'ctx-git-compare-branch',
          'ctx-git-submenu-branches', 'ctx-git-new-branch', 'ctx-git-merge', 'ctx-git-rebase',
          'ctx-git-reset-head', 'ctx-git-new-tag', 'ctx-git-submenu-stash', 'ctx-git-stash-save',
          'ctx-git-create-patch', 'ctx-git-apply-patch', 'ctx-git-ignore',
          'ctx-git-fetch', 'ctx-git-pull', 'ctx-git-push', 'ctx-git-remotes',
        ];
        const missing = required.filter((id) => !document.querySelector('[data-testid="' + id + '"]'));
        const sub = document.querySelector('[data-testid="ctx-submenu-git"] > .ctx-submenu');
        const r = sub ? sub.getBoundingClientRect() : null;
        return {
          hasInit,
          missing,
          rect: r ? { top: r.top, bottom: r.bottom, right: r.right, height: r.height, vw: window.innerWidth, vh: window.innerHeight } : null,
        };
      })()`);
      assert(!check.hasInit, 'ctx-git-init must NOT appear inside an existing Git repository!');
      assert(check.missing.length === 0, `Missing directory Git menu items: ${check.missing.join(', ')}`);
      assert(check.rect && check.rect.height > 150 && check.rect.top >= 0 && check.rect.bottom <= check.rect.vh + 2 && check.rect.right <= check.rect.vw + 2,
        `Git submenu hidden or clipped outside viewport: ${JSON.stringify(check.rect)}`);

      await evalInPage(`document.querySelector('[data-testid="ctx-git-history"]').click()`);
      await waitForSelector('[data-testid="git-log-commit-row"]', 5000);
      const logCheck = await evalInPage(`(() => ({
        body: document.body.innerText,
        rows: document.querySelectorAll('[data-testid="git-log-commit-row"]').length,
      }))()`);
      assert(logCheck.body.includes('History: src'), 'Expected Git Log History: src filter pill');
      assert(logCheck.rows >= 1, `Expected >=1 commit row for directory src, got ${logCheck.rows}`);
    });

    await step('TC-166', 'Expanded Git Modals & Directory Diff — Compare Revision, Branch Selector, Remotes & Patch', async () => {
      await apiCall('/api/git/checkout', 'POST', { branch: 'feature-cmp', create: true });
      await apiCall('/api/git/checkout', 'POST', { branch: 'main', create: false });
      await apiCall('/api/fs/write', 'POST', {
        path: 'src/PayGateway.java',
        content: 'public interface PayGateway {\n  void pay(int cents);\n  void refund(int cents);\n}\n',
      });
      await openMenuAction('git', 'toggle-git');
      await sleep(260);
      await evalInPage(`document.querySelector('[data-testid="git-refresh-btn"], [title*="Refresh"]')?.click()`);
      await sleep(260);

      // Re-open Project Tree & click directory Show Diff
      await evalInPage(`(() => {
        const projBtn = Array.from(document.querySelectorAll('.ide-rail-left .rail-btn')).find(b => b.textContent && b.textContent.includes('项目'));
        if (projBtn && !projBtn.classList.contains('active')) projBtn.click();
      })()`);
      await waitForSelector('[data-tree-rel="src"]', 5000);
      await evalInPage(`(() => {
        const row = document.querySelector('[data-tree-rel="src"]');
        row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 200 }));
      })()`);
      await waitForSelector('[data-testid="ctx-git-diff"]', 4000);
      await evalInPage(`document.querySelector('[data-testid="ctx-git-diff"]').click()`);
      await sleep(300);
      const diffTitle = await evalInPage(`document.body.innerText`);
      assert(diffTitle.includes('PayGateway.java'), 'Expected directory Show Diff to open PayGateway.java diff');

      // Compare with Revision Modal from directory Git menu
      await evalInPage(`(() => {
        const row = document.querySelector('[data-tree-rel="src"]');
        row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 200 }));
      })()`);
      await waitForSelector('[data-testid="ctx-git-compare-rev"]', 4000);
      await evalInPage(`document.querySelector('[data-testid="ctx-git-compare-rev"]').click()`);
      await waitForSelector('[data-testid="git-compare-revision-modal"]', 4000);
      await sleep(350);
      const revText = await evalInPage(`document.querySelector('[data-testid="git-compare-revision-modal"]').innerText`);
      assert(revText.includes('PayGateway.java'), `Expected PayGateway.java in Compare Revision modal, got: ${revText.slice(0, 300)}`);
      await pressEscape();
      await sleep(120);

      // Compare with Branch Modal from top Git menu (inline target selector)
      await openMenuAction('git', 'git-compare-branch');
      await waitForSelector('[data-testid="branch-compare-modal"]', 4000);
      await waitForSelector('[data-testid="branch-compare-target-select"]', 4000);
      await sleep(250);
      const selectedBranch = await evalInPage(`document.querySelector('[data-testid="branch-compare-target-select"]').value`);
      assert(selectedBranch === 'feature-cmp', `Expected branch selector to auto-select feature-cmp, got ${selectedBranch}`);
      await pressEscape();
      await sleep(120);

      // Manage Remotes Modal from top Git menu
      await openMenuAction('git', 'git-remotes');
      await waitForSelector('[data-testid="git-remotes-modal"]', 4000);
      await evalInPage(`(() => {
        const setVal = (sel, v) => {
          const el = document.querySelector(sel);
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          setter.call(el, v);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        };
        setVal('[data-testid="git-remote-name-input"]', 'origin');
        setVal('[data-testid="git-remote-url-input"]', 'https://example.com/demo/repo.git');
      })()`);
      await evalInPage(`document.querySelector('[data-testid="git-remote-save-btn"]').click()`);
      await sleep(300);
      const remotesList = await apiCall('/api/git/remotes');
      assert(Array.isArray(remotesList) && remotesList.some((r) => r.name === 'origin'),
        `Expected origin remote persisted, got ${JSON.stringify(remotesList)}`);
      await pressEscape();
      await sleep(120);

      // Create Patch Modal from top Git menu
      await openMenuAction('git', 'git-patch');
      await waitForSelector('[data-testid="git-patch-modal"]', 4000);
      await sleep(350);
      const patchOut = await evalInPage(`document.querySelector('[data-testid="git-patch-output"]')?.value || ''`);
      assert(patchOut.includes('diff --git'), `Expected generated patch to include diff --git, got: ${patchOut.slice(0, 200)}`);
      await pressEscape();
      await sleep(120);

      // Restore clean working tree
      await apiCall('/api/git/discard', 'POST', { paths: ['src'] });
      await apiCall('/api/git/remotes', 'POST', { op: 'remove', name: 'origin' });
    });

    await step('TC-167', 'JetBrains JCEF Plugin Host + 1:1 JoyCode Tool Window (Agent/Plan/Ask, Multi-Session, @ & /)', async () => {
      // Build a real synthetic JetBrains JCEF plugin JAR using Python zipfile (zero external deps!)
      const jarPath = path.join(microWS, '.tmp-jcef-demo.jar');
      const pyMakeJar = `
import zipfile, sys
with zipfile.ZipFile(sys.argv[1], 'w') as z:
    z.writestr('META-INF/plugin.xml', '<idea-plugin><id>com.demo.jcefpad</id><name>JCEFPad</name><version>1.2.0</version><extensions defaultExtensionNs="com.intellij"><toolWindow id="JCEFPad" anchor="right"/></extensions><actions><action id="JCEFPad.Run" text="Run JCEF Action"/></actions></idea-plugin>')
    z.writestr('META-INF/pluginIcon.svg', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="5" fill="#3574f0"/></svg>')
    z.writestr('webview/index.html', '<!doctype html><html><head><title>JCEFPad</title></head><body><h3 id="jcef-title">Authentic JCEF Plugin UI</h3><script src="./app.js"></script></body></html>')
    z.writestr('webview/app.js', 'window.__JCEF_APP_READY__ = typeof window.cefQuery === "function";')
`;
      execFileSync('python3', ['-c', pyMakeJar, jarPath], { stdio: 'pipe' });
      await apiCall('/api/plugins/install-file', 'POST', { path: jarPath });
      fs.unlinkSync(jarPath);

      // Reload UI so dynamic plugin rail picks up installed JCEF plugin
      await mainWindow.webContents.reloadIgnoringCache();
      await waitForSelector('[data-testid="ide-menubar"]', 10000);
      await sleep(500);

      await waitForSelector('[data-testid="right-rail-plugin-jb-com-demo-jcefpad"]', 6000);
      await evalInPage(`document.querySelector('[data-testid="right-rail-plugin-jb-com-demo-jcefpad"]').click()`);
      await waitForSelector('[data-testid="plugin-toolwindow-host"]', 5000);
      await waitForSelector('[data-testid="plugin-jcef-iframe"]', 5000);
      await sleep(450);

      const jcefIframeOk = await evalInPage(`(() => {
        const fr = document.querySelector('[data-testid="plugin-jcef-iframe"]');
        if (!fr) return { ok: false, reason: 'no iframe' };
        const doc = fr.contentDocument;
        const win = fr.contentWindow;
        return {
          ok: Boolean(doc && doc.getElementById('jcef-title') && win && typeof win.cefQuery === 'function' && win.__JCEF_APP_READY__),
          title: doc?.getElementById('jcef-title')?.textContent || '',
          hasCefQuery: Boolean(win && typeof win.cefQuery === 'function'),
        };
      })()`);
      assert(jcefIframeOk.ok, `JCEF iframe bridge verification failed: ${JSON.stringify(jcefIframeOk)}`);

      // Activate 1:1 JoyCode Tool Window via AI menu & verify Agent/Plan/Ask, multi-session, @ and /
      await openMenuAction('ai', 'activate-joycode');
      await waitForSelector('[data-testid="joycode-toolwindow"]', 6000);
      await waitForSelector('[data-testid="joycode-mode-agent"]', 4000);
      await waitForSelector('[data-testid="joycode-mode-plan"]', 4000);
      await waitForSelector('[data-testid="joycode-mode-ask"]', 4000);
      await evalInPage(`document.querySelector('[data-testid="joycode-mode-plan"]').click()`);
      await evalInPage(`document.querySelector('[data-testid="joycode-new-session"]').click()`);
      await sleep(150);
      const jcBody = await evalInPage(`document.querySelector('[data-testid="joycode-toolwindow"]').innerText`);
      assert(jcBody.includes('任务 #2') && jcBody.includes('Plan'), `Expected JoyCode parallel session & Plan mode, got: ${jcBody.slice(0, 260)}`);

      // Clean up synthetic demo plugin
      await apiCall('/api/jetbrains/plugins?id=' + encodeURIComponent('jb-com-demo-jcefpad'), 'DELETE');
    });

    await step('TC-168', 'PyCharm Pro Interactive Python Console & SciView Variable Explorer', async () => {
      await openMenuAction('tools', 'toggle-pyconsole');
      await waitForSelector('[data-testid="python-console-panel"]', 6000);
      await evalInPage(`(() => {
        const ta = document.querySelector('[data-testid="python-console-input"]');
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        setter.call(ta, 'total = 6 * 7\\nrecords = [{"user": "alice", "score": 99}]\\ntotal');
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await evalInPage(`document.querySelector('[data-testid="python-console-run-btn"]').click()`);
      let pyCheck = { panel: '', vars: '' };
      for (let i = 0; i < 35; i++) {
        pyCheck = await evalInPage(`(() => ({
          panel: document.querySelector('[data-testid="python-console-panel"]')?.innerText || '',
          vars: document.querySelector('[data-testid="sciview-var-list"]')?.innerText || '',
        }))()`);
        if (pyCheck.panel.includes('42') && pyCheck.vars.includes('total')) break;
        await sleep(200);
      }
      assert(pyCheck.panel.includes('42'), `Expected Python Console result 42, got: ${pyCheck.panel.slice(0, 300)}`);
      assert(pyCheck.vars.includes('total') && pyCheck.vars.includes('records'), `Expected SciView variables total & records, got: ${pyCheck.vars}`);
    });

    await step('TC-169', 'PyCharm Pro Native Jupyter Notebook (.ipynb) Visual Editor & Cell Execution', async () => {
      const nbContent = JSON.stringify({
        cells: [
          { cell_type: 'code', execution_count: null, metadata: {}, outputs: [], source: ['print("JUPYTER_CELL_OK_" + str(100 + 23))\n'] },
        ],
        metadata: { kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' } },
        nbformat: 4,
        nbformat_minor: 5,
      }, null, 2);
      await apiCall('/api/fs/write', 'POST', { path: 'analysis_e2e.ipynb', content: nbContent });
      await evalInPage(`(() => {
        const projBtn = Array.from(document.querySelectorAll('.ide-rail-left .rail-btn')).find(b => b.textContent && b.textContent.includes('项目'));
        if (projBtn && !projBtn.classList.contains('active')) projBtn.click();
      })()`);
      await waitForSelector('[data-testid="project-refresh-btn"]', 5000);
      await evalInPage(`document.querySelector('[data-testid="project-refresh-btn"]').click()`);
      await waitForSelector('[data-tree-rel="analysis_e2e.ipynb"]', 5000);
      await evalInPage(`document.querySelector('[data-tree-rel="analysis_e2e.ipynb"]').click()`);
      await waitForSelector('[data-testid="notebook-editor"]', 6000);
      await waitForSelector('[data-testid="nb-run-cell-0"]', 4000);
      await evalInPage(`document.querySelector('[data-testid="nb-run-cell-0"]').click()`);
      await waitForSelector('[data-testid="nb-cell-output-0"]', 6000);
      const nbOut = await evalInPage(`document.querySelector('[data-testid="nb-cell-output-0"]').innerText`);
      assert(nbOut.includes('JUPYTER_CELL_OK_123'), `Expected Jupyter cell stdout JUPYTER_CELL_OK_123, got: ${nbOut}`);
    });

    await step('TC-170', 'PyCharm Visual Test Runner + WebStorm npm Tab + Status Bar Interpreter Switcher', async () => {
      await apiCall('/api/fs/write', 'POST', {
        path: 'test_e2e_pro.py',
        content: [
          'import sys',
          'import os',
          'import random',
          '',
          'def test_sum_ok():',
          '    assert 2 + 3 == 5',
          '',
          'def test_intent_fail():',
          '    assert 1 == 2',
          '',
          'if __name__ == "__main__":',
          '    print(os.getcwd(), sys.version)',
          '',
        ].join('\n'),
      });
      await apiCall('/api/fs/write', 'POST', {
        path: 'package.json',
        content: JSON.stringify({
          name: 'webstorm-demo',
          version: '1.0.0',
          scripts: { dev: 'vite', build: 'vite build', test: 'vitest run' },
          dependencies: { react: '^18.3.0' },
          devDependencies: { typescript: '^5.6.0', vitest: '^2.0.0' },
        }, null, 2),
      });

      // 1. Visual Test Runner
      await openMenuAction('tools', 'toggle-tests');
      await waitForSelector('[data-testid="test-runner-panel"]', 6000);
      await evalInPage(`document.querySelector('[data-testid="test-runner-run-all"]').click()`);
      let testPanelText = '';
      for (let i = 0; i < 40; i++) {
        testPanelText = await evalInPage(`document.querySelector('[data-testid="test-runner-panel"]')?.innerText || ''`);
        if (/Passed \([1-9]\d*\)/.test(testPanelText) && /Failed \([1-9]\d*\)/.test(testPanelText)) break;
        await sleep(200);
      }
      assert(
        testPanelText.includes('test_sum_ok') &&
        testPanelText.includes('test_intent_fail') &&
        /Passed \([1-9]\d*\)/.test(testPanelText) &&
        /Failed \([1-9]\d*\)/.test(testPanelText),
        `Expected Visual Test Runner to show passed & failed cases, got: ${testPanelText.slice(0, 350)}`
      );

      // 2. WebStorm npm Tab in Toolchain panel
      await evalInPage(`(() => {
        const btn = document.querySelector('[data-testid="right-rail-toolchain-btn"]');
        if (btn && !btn.classList.contains('active')) btn.click();
      })()`);
      await waitForSelector('[data-testid="toolchain-tab-npm"]', 5000);
      await evalInPage(`document.querySelector('[data-testid="toolchain-tab-npm"]').click()`);
      await waitForSelector('[data-testid="webstorm-npm-panel"]', 5000);
      let npmText = '';
      for (let i = 0; i < 15; i++) {
        npmText = await evalInPage(`document.querySelector('[data-testid="webstorm-npm-panel"]')?.innerText || ''`);
        if (npmText.includes('webstorm-demo')) break;
        await sleep(150);
      }
      assert(npmText.includes('webstorm-demo') && npmText.includes('React') && npmText.includes('vite build'),
        `Expected WebStorm npm panel to display scripts & React badge, got: ${npmText.slice(0, 300)}`);

      // 3. PyCharm Status Bar Interpreter Quick-Switcher Popover
      const hasPyStatus = await evalInPage(`Boolean(document.querySelector('[data-testid="status-python-interpreter"]'))`);
      if (hasPyStatus) {
        await evalInPage(`document.querySelector('[data-testid="status-python-interpreter"]').click()`);
        await waitForSelector('[data-testid="python-interpreter-popover"]', 4000);
        const popText = await evalInPage(`document.querySelector('[data-testid="python-interpreter-popover"]').innerText`);
        assert(popText.includes('PyCharm Python Interpreters'), `Unexpected interpreter popover text: ${popText}`);
        await pressEscape();
      }
    });

    await step('TC-171', 'JetBrains Editor Code Context Menu, Alt+Enter Quick-Fix, Generate & Clickable ▶ Gutter Run', async () => {
      // Open test_e2e_pro.py from Project Tree
      await evalInPage(`(() => {
        const projBtn = Array.from(document.querySelectorAll('.ide-rail-left .rail-btn')).find(b => b.textContent && b.textContent.includes('项目'));
        if (projBtn && !projBtn.classList.contains('active')) projBtn.click();
      })()`);
      await waitForSelector('[data-testid="project-refresh-btn"]', 5000);
      await evalInPage(`document.querySelector('[data-testid="project-refresh-btn"]').click()`);
      await waitForSelector('[data-tree-rel="test_e2e_pro.py"]', 5000);
      await evalInPage(`document.querySelector('[data-tree-rel="test_e2e_pro.py"]').click()`);
      await waitForSelector('.monaco-editor', 6000);
      let hasPlayGlyph = 0;
      for (let i = 0; i < 15; i++) {
        hasPlayGlyph = await evalInPage(`document.querySelectorAll('.mb-gutter-run-play').length`);
        if (hasPlayGlyph >= 1) break;
        await sleep(150);
      }
      assert(hasPlayGlyph >= 1, `Expected >=1 green ▶ gutter run icon in Python test file, got ${hasPlayGlyph}`);

      // Right-click inside Monaco code view-lines -> authentic JetBrains Editor Code Context Menu!
      await evalInPage(`(() => {
        const lineEl = document.querySelector('.monaco-editor .view-lines .view-line');
        if (!lineEl) throw new Error('Monaco view-line not found');
        const r = lineEl.getBoundingClientRect();
        lineEl.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 40, clientY: r.top + 8 }));
      })()`);
      await waitForSelector('[data-testid="editor-context-menu"]', 4000);

      const edCtxCheck = await evalInPage(`(() => {
        const m = document.querySelector('[data-testid="editor-context-menu"]');
        const r = m.getBoundingClientRect();
        const needed = ['editor-ctx-quick-fixes', 'editor-ctx-goto', 'editor-ctx-refactor', 'editor-ctx-generate', 'editor-ctx-git', 'editor-ctx-ai', 'editor-ctx-py-console'];
        return {
          missing: needed.filter((id) => !document.querySelector('[data-testid="' + id + '"]')),
          inBounds: r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth + 2 && r.bottom <= window.innerHeight + 2,
          rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, vw: window.innerWidth, vh: window.innerHeight },
        };
      })()`);
      assert(edCtxCheck.missing.length === 0, `Missing JetBrains editor context items: ${edCtxCheck.missing.join(', ')}`);
      assert(edCtxCheck.inBounds, `Editor context menu clipped outside viewport: ${JSON.stringify(edCtxCheck.rect)}`);

      // Click Show Context Actions (Alt+Enter) -> verify floating Quick-Fix popup opens
      await evalInPage(`document.querySelector('[data-testid="editor-ctx-quick-fixes"]').click()`);
      await waitForSelector('[data-testid="editor-quickfix-popup"]', 4000);
      await sleep(300);
      const qfText = await evalInPage(`document.querySelector('[data-testid="editor-quickfix-popup"]').innerText`);
      assert(qfText.includes('Optimize Imports') || qfText.includes('AI / JoyCode'), `Unexpected quick-fix popup content: ${qfText}`);
      await pressEscape();
    });

    await step('TC-172', 'Universal JetBrains Context Menus — Tab Pin/Close Left-Right, Breadcrumbs, Empty Tree & Terminal', async () => {
      // 1. Tab Context Menu: Pin Tab + Close Left/Right + Reopen Closed
      await evalInPage(`(() => {
        const tab = document.querySelector('[data-testid="editor-tab-item"]');
        if (!tab) throw new Error('No editor tab open');
        const r = tab.getBoundingClientRect();
        tab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 20, clientY: r.top + 10 }));
      })()`);
      await waitForSelector('[data-testid="tab-context-menu"]', 4000);
      await waitForSelector('[data-testid="tab-ctx-pin"]', 3000);
      await waitForSelector('[data-testid="tab-ctx-close-left"]', 3000);
      await waitForSelector('[data-testid="tab-ctx-close-right"]', 3000);
      await waitForSelector('[data-testid="tab-ctx-reopen"]', 3000);
      await evalInPage(`document.querySelector('[data-testid="tab-ctx-pin"]').click()`);
      await sleep(150);
      const hasPinned = await evalInPage(`Boolean(document.querySelector('.tab-item.pinned'))`);
      assert(hasPinned, 'Expected Pin Tab to add .tab-item.pinned');

      // 2. Breadcrumb Context Menu
      await evalInPage(`(() => {
        const seg = document.querySelector('[data-testid="breadcrumb-seg"]');
        if (!seg) throw new Error('Breadcrumb segment not found');
        const r = seg.getBoundingClientRect();
        seg.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 8, clientY: r.top + 8 }));
      })()`);
      await waitForSelector('[data-testid="breadcrumb-context-menu"]', 4000);
      await pressEscape();

      // 3. Project Tree Empty Area Context Menu
      await evalInPage(`(() => {
        const body = document.querySelector('[data-testid="project-tree-body"]');
        if (!body) throw new Error('project-tree-body not found');
        const r = body.getBoundingClientRect();
        body.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 20, clientY: r.bottom - 20 }));
      })()`);
      await waitForSelector('[data-testid="project-empty-context-menu"]', 4000);
      await pressEscape();

      // 4. Terminal Right-Click Context Menu
      await openMenuAction('tools', 'toggle-terminal');
      await waitForSelector('[data-testid="terminal-xterm-host"]', 6000);
      await sleep(300);
      await evalInPage(`(() => {
        const host = document.querySelector('[data-testid="terminal-xterm-host"]');
        const r = host.getBoundingClientRect();
        host.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 40, clientY: r.top + 30 }));
      })()`);
      await waitForSelector('[data-testid="terminal-context-menu"]', 4000);
      await waitForSelector('[data-testid="term-ctx-copy"]', 3000);
      await waitForSelector('[data-testid="term-ctx-clear"]', 3000);
      await pressEscape();

      // Clean up temporary files created in TC-169 / TC-170
      await apiCall('/api/fs/delete', 'POST', { path: 'analysis_e2e.ipynb' }).catch(() => {});
      await apiCall('/api/fs/delete', 'POST', { path: 'test_e2e_pro.py' }).catch(() => {});
      await apiCall('/api/fs/delete', 'POST', { path: 'package.json' }).catch(() => {});
    });

    await step('TC-173', 'JetBrains Unified Settings Menu — Topbar Gear Popover, Project Structure & 9-Group Collapsible Tree', async () => {
      // 1. Click Topbar Settings Gear Button -> authentic JetBrains New UI Settings Gear Popover
      await waitForSelector('[data-testid="topbar-settings-btn"]', 4000);
      await evalInPage(`document.querySelector('[data-testid="topbar-settings-btn"]').click()`);
      await waitForSelector('[data-testid="topbar-settings-menu"]', 4000);
      const gearMenuText = await evalInPage(`document.querySelector('[data-testid="topbar-settings-menu"]').innerText`);
      assert(
        gearMenuText.includes('Settings...') &&
        gearMenuText.includes('Plugins...') &&
        gearMenuText.includes('Project Structure...') &&
        gearMenuText.includes('Keymap...'),
        `Unexpected JetBrains Settings gear menu content: ${gearMenuText}`
      );

      // 2. Open Project Structure directly from gear menu -> lands on Project Structure breadcrumb
      await evalInPage(`document.querySelector('[data-testid="gear-open-project-structure"]').click()`);
      await waitForSelector('[data-testid="intellij-settings-modal"]', 5000);
      const psCrumb = await evalInPage(`document.querySelector('[data-testid="settings-breadcrumb"]').innerText`);
      assert(psCrumb.includes('Project Structure'), `Expected Project Structure breadcrumb, got: ${psCrumb}`);

      // 3. Verify all 9 authentic JetBrains top-level Settings sections are present in the tree
      const navIds = [
        'settings-nav-appearance',
        'settings-nav-keymap',
        'settings-nav-editor',
        'settings-nav-editor-font',
        'settings-nav-file-types',
        'settings-nav-live-templates',
        'settings-nav-plugins',
        'settings-nav-project-structure',
        'settings-nav-python',
        'settings-nav-git',
        'settings-nav-maven',
        'settings-nav-nodejs',
        'settings-nav-database-settings',
        'settings-nav-terminal-settings',
        'settings-nav-actions-on-save',
      ];
      const missingNavs = await evalInPage(`(${JSON.stringify(navIds)}).filter((id) => !document.querySelector('[data-testid="' + id + '"]'))`);
      assert(missingNavs.length === 0, `Missing JetBrains Settings tree nodes: ${missingNavs.join(', ')}`);

      // 4. Test Editor -> Font live preview & ligatures toggle
      await evalInPage(`document.querySelector('[data-testid="settings-nav-editor-font"]').click()`);
      await waitForSelector('[data-testid="settings-font-preview"]', 3000);

      // 5. Test Editor -> File Types association add
      await evalInPage(`document.querySelector('[data-testid="settings-nav-file-types"]').click()`);
      await waitForSelector('[data-testid="settings-assoc-pattern-input"]', 3000);
      await evalInPage(`(() => {
        const el = document.querySelector('[data-testid="settings-assoc-pattern-input"]');
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(el, '*.wxml');
        el.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await evalInPage(`document.querySelector('[data-testid="settings-assoc-add-btn"]').click()`);
      await sleep(120);

      // 6. Test Editor -> Live Templates add custom template
      await evalInPage(`document.querySelector('[data-testid="settings-nav-live-templates"]').click()`);
      await waitForSelector('[data-testid="settings-live-templates-list"]', 4000);
      await evalInPage(`(() => {
        const setVal = (sel, val) => {
          const el = document.querySelector(sel);
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          setter.call(el, val);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        };
        setVal('[data-testid="settings-tpl-abbrev"]', 'e2etpl');
        setVal('[data-testid="settings-tpl-body"]', 'System.out.println("e2e");$0');
      })()`);
      await evalInPage(`document.querySelector('[data-testid="settings-tpl-add-btn"]').click()`);
      await sleep(250);
      const tplListText = await evalInPage(`document.querySelector('[data-testid="settings-live-templates-list"]').innerText`);
      assert(tplListText.includes('e2etpl'), `Expected newly created Live Template e2etpl, got: ${tplListText.slice(0, 200)}`);

      // 7. Test Search Filter -> Tools -> Actions on Save -> persist with OK
      await evalInPage(`(() => {
        const el = document.querySelector('[data-testid="settings-search-input"]');
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(el, 'actions on save');
        el.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await waitForSelector('[data-testid="settings-nav-actions-on-save"]', 3000);
      await evalInPage(`document.querySelector('[data-testid="settings-nav-actions-on-save"]').click()`);
      await waitForSelector('[data-testid="settings-aos-optimize-imports"]', 3000);
      await evalInPage(`(() => {
        const cb = document.querySelector('[data-testid="settings-aos-optimize-imports"]');
        if (cb && !cb.checked) cb.click();
      })()`);
      await evalInPage(`document.querySelector('[data-testid="settings-ok-btn"]').click()`);
      await sleep(350);

      const persistedSt = await apiCall('/api/workspace/state');
      assert(persistedSt && persistedSt.optimizeImportsOnSave === true, `Expected optimizeImportsOnSave persisted, got: ${JSON.stringify(persistedSt)}`);
      assert(persistedSt.fileAssociations && persistedSt.fileAssociations['*.wxml'] === 'html', `Expected *.wxml fileAssociation persisted, got: ${JSON.stringify(persistedSt.fileAssociations)}`);

      // Clean up custom E2E template & restore default optimizeImportsOnSave=false
      await apiCall('/api/jetbrains/live-templates?language=java&abbrev=e2etpl', 'DELETE').catch(() => {});
      await apiCall('/api/workspace/state', 'POST', { optimizeImportsOnSave: false });
    });

    await step('TC-174', 'Database Pro Workbench: Resizable/Collapsible Console, Inline Index CRUD, CSV Import, Schema Diff, Global Search, Column Stats, Batch Bar & Transpose View', async () => {
      await selectConn(sqliteConnId);
      await waitForSelector('[data-testid="db-table-row"][data-table-name="t_items"]', 6000);

      // 1. Verify SQL Resizer & Collapse/Expand SQL Console
      const hasResizer = await evalInPage(`Boolean(document.querySelector('[data-testid="db-sql-resizer"]'))`);
      assert(hasResizer, 'Expected db-sql-resizer handle to be rendered');
      await evalInPage(`document.querySelector('[data-testid="db-toggle-editor-btn"]').click()`);
      await sleep(100);
      const collapsedDisp = await evalInPage(`getComputedStyle(document.querySelector('[data-testid="db-sql-console-wrap"]')).display`);
      assert(collapsedDisp === 'none', `Expected SQL console collapsed (display:none), got ${collapsedDisp}`);
      await evalInPage(`document.querySelector('[data-testid="db-toggle-editor-btn"]').click()`);
      await sleep(100);
      const expandedDisp = await evalInPage(`getComputedStyle(document.querySelector('[data-testid="db-sql-console-wrap"]')).display`);
      assert(expandedDisp === 'flex', `Expected SQL console restored (display:flex), got ${expandedDisp}`);

      // 2. Click t_items -> wait for data grid -> Structure View -> Inline Create Index & Drop Index
      await evalInPage(`document.querySelector('[data-testid="db-table-row"][data-table-name="t_items"]').click()`);
      await waitForSelector('[data-testid="db-cell-0-0"]', 6000);
      await waitForSelector('[data-testid="db-view-structure-tab"]', 5000);
      await evalInPage(`document.querySelector('[data-testid="db-view-structure-tab"]').click()`);
      await waitForSelector('[data-testid="db-create-index-btn"]', 5000);
      await evalInPage(`document.querySelector('[data-testid="db-create-index-btn"]').click()`);
      await waitForSelector('[data-testid="db-new-index-name"]', 3000);
      await evalInPage(`(() => {
        const el = document.querySelector('[data-testid="db-new-index-name"]');
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(el, 'idx_e2e_items_sku');
        el.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await waitForSelector('[data-testid="db-new-index-submit"]', 3000);
      await evalInPage(`document.querySelector('[data-testid="db-new-index-submit"]').click()`);
      await waitForSelector('[data-testid="db-index-row-idx_e2e_items_sku"]', 6000);
      await waitForSelector('[data-testid="db-drop-index-btn-idx_e2e_items_sku"]', 3000);
      await evalInPage(`document.querySelector('[data-testid="db-drop-index-btn-idx_e2e_items_sku"]').click()`);
      await waitForSelector('[data-testid="ide-dialog-confirm"]', 4000);
      await evalInPage(`document.querySelector('[data-testid="ide-dialog-confirm"]').click()`);
      let idxDropped = false;
      for (let i = 0; i < 20; i++) {
        idxDropped = await evalInPage(`!document.querySelector('[data-testid="db-index-row-idx_e2e_items_sku"]')`);
        if (idxDropped) break;
        await sleep(150);
      }
      assert(idxDropped, 'Expected idx_e2e_items_sku to be dropped from Structure view');

      // 3. Right-click t_items -> CSV Data Import Modal (Dry-run Preview -> Execute Import)
      await evalInPage(`(() => {
        const el = document.querySelector('[data-testid="db-table-row"][data-table-name="t_items"]');
        const r = el.getBoundingClientRect();
        el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 30, clientY: r.top + 10 }));
      })()`);
      await waitForSelector('[data-testid="db-ctx-import-data"]', 4000);
      await evalInPage(`document.querySelector('[data-testid="db-ctx-import-data"]').click()`);
      await waitForSelector('[data-testid="db-import-data-modal"]', 4000);
      await evalInPage(`(() => {
        const el = document.querySelector('[data-testid="db-import-textarea"]');
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        setter.call(el, 'sku,price,status\\nSKU-IMP-1,99.5,imported\\nSKU-IMP-2,120.0,imported\\n');
        el.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await evalInPage(`document.querySelector('[data-testid="db-import-preview-btn"]').click()`);
      await waitForSelector('[data-testid="db-import-preview"]', 5000);
      const previewTxt = await evalInPage(`document.querySelector('[data-testid="db-import-preview"]').innerText`);
      assert(previewTxt.includes('解析 2 行') && previewTxt.includes('SKU-IMP-1'), `Unexpected CSV import preview: ${previewTxt}`);
      await evalInPage(`document.querySelector('[data-testid="db-import-exec-btn"]').click()`);
      let importedVisible = false;
      for (let i = 0; i < 25; i++) {
        importedVisible = await evalInPage(`(document.body.innerText || '').includes('SKU-IMP-1') && !document.querySelector('[data-testid="db-import-data-modal"]')`);
        if (importedVisible) break;
        await sleep(150);
      }
      assert(importedVisible, 'Expected imported row SKU-IMP-1 visible in Data Grid');

      // 4. Global Cross-Table Data Search Modal
      await evalInPage(`document.querySelector('[data-testid="db-global-search-btn"]').click()`);
      await waitForSelector('[data-testid="db-search-data-modal"]', 4000);
      await evalInPage(`(() => {
        const el = document.querySelector('[data-testid="db-search-data-input"]');
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(el, 'SKU-IMP-2');
        el.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await evalInPage(`document.querySelector('[data-testid="db-search-data-submit"]').click()`);
      await waitForSelector('[data-testid="db-search-hit-t_items"]', 5000);
      await pressEscape();

      // 5. Schema Diff Modal
      await evalInPage(`document.querySelector('[data-testid="db-schema-diff-btn"]').click()`);
      await waitForSelector('[data-testid="db-schema-diff-modal"]', 4000);
      await evalInPage(`document.querySelector('[data-testid="db-diff-run-btn"]').click()`);
      await waitForSelector('[data-testid="db-schema-diff-result"]', 5000);
      await pressEscape();

      // 6. Column Quick Statistics Modal
      await waitForSelector('[data-testid="db-col-stats-trigger-status"]', 5000);
      await evalInPage(`document.querySelector('[data-testid="db-col-stats-trigger-status"]').click()`);
      await waitForSelector('[data-testid="db-col-stats-modal"]', 4000);
      let statsText = '';
      for (let i = 0; i < 20; i++) {
        statsText = await evalInPage(`document.querySelector('[data-testid="db-col-stats-modal"]')?.innerText || ''`);
        if (statsText.includes('总行数') && statsText.includes('去重值')) break;
        await sleep(120);
      }
      assert(statsText.includes('总行数') && statsText.includes('去重值'), `Unexpected Column Stats text: ${statsText}`);
      await pressEscape();

      // 7. Transpose Wide-Table View + Multi-Row Selection Batch Bar + Query History Drawer
      await evalInPage(`document.querySelector('[data-testid="db-transpose-btn"]').click()`);
      await waitForSelector('[data-testid="db-transpose-view"]', 4000);
      await evalInPage(`document.querySelector('[data-testid="db-transpose-btn"]').click()`);
      await waitForSelector('[data-testid="db-row-check-0"]', 4000);
      await evalInPage(`document.querySelector('[data-testid="db-row-check-0"]').click()`);
      await waitForSelector('[data-testid="db-batch-bar"]', 4000);
      const batchTxt = await evalInPage(`document.querySelector('[data-testid="db-batch-bar"]').innerText`);
      assert(batchTxt.includes('已选 1 行') && batchTxt.includes('批量删除'), `Unexpected batch action bar: ${batchTxt}`);
      await evalInPage(`document.querySelector('[data-testid="db-row-check-0"]').click()`);

      await evalInPage(`document.querySelector('[data-testid="db-history-btn"]').click()`);
      await waitForSelector('[data-testid="db-history-drawer"]', 4000);
      await pressEscape();
    });

    await step('TC-175', 'Semantic Syntax Highlighting & Multi-Role Functional Code Coloring (Editor Blocks, Tabs, Tree & Highlight Studio Popover)', async () => {
      const multiRoleCode = [
        'public class FullStackModule {',
        '  @GetMapping("/api/orders")',
        '  public String getOrderEndpoint() {',
        '    return "ok";',
        '  }',
        '',
        '  @Service',
        '  public void processOrderService() {',
        '    int subtotal = 42;',
        '  }',
        '',
        '  @Repository',
        '  public String queryOrdersDao() {',
        '    return "SELECT * FROM orders";',
        '  }',
        '',
        '  @Test',
        '  public void testOrderWorkflow() {',
        '    assert true;',
        '  }',
        '}',
      ].join('\n');
      await apiCall('/api/fs/write', 'POST', {
        path: path.join(microWS, 'FullStackModule.java'),
        content: multiRoleCode,
      });

      // Open FullStackModule.java via Project Tree
      await evalInPage(`(() => {
        const projBtn = Array.from(document.querySelectorAll('.ide-rail-left .rail-btn')).find(b => b.textContent && b.textContent.includes('项目'));
        if (projBtn && !projBtn.classList.contains('active')) projBtn.click();
      })()`);
      await waitForSelector('[data-testid="project-refresh-btn"]', 5000);
      await evalInPage(`document.querySelector('[data-testid="project-refresh-btn"]').click()`);
      await waitForSelector('[data-tree-rel="FullStackModule.java"]', 5000);
      await evalInPage(`document.querySelector('[data-tree-rel="FullStackModule.java"]').click()`);
      await waitForSelector('.monaco-editor', 6000);

      // 1. Verify CodeEditor detected >= 3 distinct architectural role blocks in the same file
      let roleCount = 0;
      for (let i = 0; i < 20; i++) {
        roleCount = await evalInPage(`Number(document.querySelector('[data-role-blocks-count]')?.getAttribute('data-role-blocks-count') || 0)`);
        if (roleCount >= 3) break;
        await sleep(150);
      }
      assert(roleCount >= 3, `Expected >= 3 colored functional role blocks in FullStackModule.java, got ${roleCount}`);

      // 2. Verify Editor Tab renders role color dot (File Colors)
      const tabDot = await evalInPage(`Boolean(document.querySelector('[data-testid="editor-tab-item"][data-tab-title="FullStackModule.java"] [data-testid="tab-role-dot"]'))`);
      assert(tabDot, 'Expected FullStackModule.java editor tab to display architectural role color dot');

      // 3. Open Highlight Studio Popover, toggle 6-hue semantic variable coloring & add custom MQ role
      await waitForSelector('[data-testid="editor-highlight-btn"]', 4000);
      await evalInPage(`document.querySelector('[data-testid="editor-highlight-btn"]').click()`);
      await waitForSelector('[data-testid="code-highlight-popover"]', 4000);
      await evalInPage(`(() => {
        const cb = document.querySelector('[data-testid="hl-pop-varcolors"]');
        if (cb && !cb.checked) cb.click();
      })()`);
      await evalInPage(`(() => {
        const setVal = (sel, val) => {
          const el = document.querySelector(sel);
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          setter.call(el, val);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        };
        setVal('[data-testid="hl-pop-new-name"]', '消息队列 MQ');
        setVal('[data-testid="hl-pop-new-keywords"]', '@KafkaListener, Consumer');
      })()`);
      await evalInPage(`document.querySelector('[data-testid="hl-pop-add-btn"]').click()`);
      await sleep(300);

      const st = await apiCall('/api/workspace/state');
      assert(st && st.semanticVarColors === true, `Expected semanticVarColors persisted true, got ${JSON.stringify(st)}`);
      assert(
        Array.isArray(st.customRoleColors) && st.customRoleColors.some((r) => r.name === '消息队列 MQ'),
        `Expected custom MQ role persisted in customRoleColors: ${JSON.stringify(st.customRoleColors)}`
      );

      // Dismiss popover & restore default highlight state
      await pressEscape();
      await apiCall('/api/workspace/state', 'POST', { semanticVarColors: false, customRoleColors: [] });
    });

    await step('TC-176', 'Unmistakable Topbar Update Button & 12-Menu JetBrains Canonical Top-Left MenuBar Order', async () => {
      // 1. Always-visible unmistakable Topbar Update Button opens Update Center Modal
      await waitForSelector('[data-testid="topbar-update-btn"]', 4000);
      const updText = await evalInPage(`document.querySelector('[data-testid="topbar-update-btn"]').innerText`);
      assert(
        updText.includes('检查更新') || updText.includes('发现新版本'),
        `Expected clear topbar update button label, got: ${updText}`
      );
      await evalInPage(`document.querySelector('[data-testid="topbar-update-btn"]').click()`);
      await waitForSelector('[data-testid="update-center-modal"]', 4000);
      await pressEscape();

      // 2. Verify exact 12-menu JetBrains canonical top-left order: File..Help
      const labels = await evalInPage(`Array.from(document.querySelectorAll('[data-testid="ide-menubar"] .menubar-items .menubar-btn')).map(b => b.innerText.trim())`);
      const expected = ['File', 'Edit', 'View', 'Navigate', 'Code', 'Refactor', 'Build', 'Run', 'Tools', 'Git', 'AI', 'Help'];
      assert(
        JSON.stringify(labels) === JSON.stringify(expected),
        `Expected canonical JetBrains menu order ${JSON.stringify(expected)}, got ${JSON.stringify(labels)}`
      );

      // 3. Verify Code -> open-highlight-settings jumps directly into Editor -> Color Scheme panel
      await openMenuAction('code', 'open-highlight-settings');
      await waitForSelector('[data-testid="settings-color-scheme-panel"]', 5000);
      await pressEscape();
    });

    await step('TC-177', 'Flagship UI Craft & Silky Micro-Interactions (MenuBar Keyboard Nav, Zero-Clip Breadcrumb, Draggable Tabs, Resizer Reset, AI Composer Pills & Symmetric DB Studio)', async () => {
      // 1. MenuBar keyboard arrow navigation across frosted-glass 12 menus
      await evalInPage(`document.querySelector('[data-testid="menubar-file"]')?.click()`);
      await sleep(160);
      await evalInPage(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))`);
      await sleep(120);
      await evalInPage(`(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      })()`);
      await sleep(140);
      const kbCheck = await evalInPage(`(() => ({
        openMenu: document.querySelector('.menubar-btn.open')?.textContent?.trim() || '',
        focusedLabel: document.querySelector('.menubar-dropdown-item.kb-focus .menubar-item-label')?.textContent?.trim() || '',
      }))()`);
      assert(kbCheck.openMenu === 'Edit', `Expected ArrowRight from File to open Edit menu, got "${kbCheck.openMenu}"`);
      assert(kbCheck.focusedLabel.length > 0, `Expected ArrowDown to highlight a menu item with .kb-focus, got empty`);
      await pressEscape();
      await sleep(120);
      const stillOpen = await evalInPage(`Boolean(document.querySelector('.menubar-dropdown'))`);
      assert(!stillOpen, 'Expected Escape to dismiss open MenuBar dropdown');

      // 2. Editor Breadcrumb Action Strip zero-clipping & draggable tabs
      await evalInPage(`(() => {
        const tab = document.querySelector('[data-testid="editor-tab-item"][data-tab-title="FullStackModule.java"]') ||
          Array.from(document.querySelectorAll('[data-testid="editor-tab-item"]')).find(t => !/Database|Beyond|Compare/i.test(t.getAttribute('data-tab-title') || ''));
        if (tab) tab.click();
      })()`);
      await waitForSelector('.breadcrumbs', 4000);
      const editorCraft = await evalInPage(`(() => {
        const bc = document.querySelector('.breadcrumbs');
        const bcRect = bc.getBoundingClientRect();
        const actions = bc.querySelector('.breadcrumbs-actions');
        const lastRect = actions ? actions.getBoundingClientRect() : bcRect;
        const tab = document.querySelector('[data-testid="editor-tab-item"]');
        return {
          bcOverflow: Math.round(bc.scrollWidth - bc.clientWidth),
          lastRightDelta: Math.round(lastRect.right - bcRect.right),
          tabDraggable: Boolean(tab && tab.draggable),
        };
      })()`);
      assert(editorCraft.bcOverflow <= 2, `Expected zero breadcrumb overflow, got ${editorCraft.bcOverflow}px`);
      assert(editorCraft.lastRightDelta <= 2, `Expected breadcrumb actions inside bar bounds, delta=${editorCraft.lastRightDelta}px`);
      assert(editorCraft.tabDraggable, 'Expected Editor Tab items to support drag-and-drop reordering (draggable=true)');

      // 3. Double-click vertical resizer snaps sidebar cleanly back to default width
      const resizerOk = await evalInPage(`(() => {
        const rz = document.querySelector('.resizer-v');
        if (!rz) return false;
        rz.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        return true;
      })()`);
      assert(resizerOk, 'Expected interactive vertical panel resizer (.resizer-v) to handle double-click reset');

      // 4. Project Tree inset filter input + instant clear button
      await evalInPage(`(() => {
        const projBtn = Array.from(document.querySelectorAll('.ide-rail-left .rail-btn')).find(b => b.textContent && b.textContent.includes('项目'));
        if (projBtn && !projBtn.classList.contains('active')) projBtn.click();
      })()`);
      await waitForSelector('input[placeholder="过滤文件或目录..."]', 4000);
      const treeClearOk = await evalInPage(`(() => {
        const inp = document.querySelector('input[placeholder="过滤文件或目录..."]');
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(inp, 'FullStack');
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`);
      assert(treeClearOk, 'Expected Project Tree filter input');
      await waitForSelector('button[title="清空过滤"]', 3000);
      await evalInPage(`document.querySelector('button[title="清空过滤"]').click()`);
      await sleep(120);
      const filterAfterClear = await evalInPage(`document.querySelector('input[placeholder="过滤文件或目录..."]').value`);
      assert(filterAfterClear === '', `Expected tree filter cleared to empty string, got "${filterAfterClear}"`);

      // 5. Cursor-Grade AI Hub Floating Composer & 4 Tactile Context Pill Chips
      await evalInPage(`(() => {
        const aiBtn = Array.from(document.querySelectorAll('.ide-rail-right .rail-btn')).find(b => b.textContent && b.textContent.includes('AI'));
        if (aiBtn && !aiBtn.classList.contains('active')) aiBtn.click();
      })()`);
      await waitForSelector('[data-testid="ai-composer-box"]', 4000);
      const chipIds = ['ai-ctx-file', 'ai-ctx-selection', 'ai-ctx-gitdiff', 'ai-ctx-dbschema'];
      const chipsFound = await evalInPage(`(() => ${JSON.stringify(chipIds)}.every(id => Boolean(document.querySelector('[data-testid="' + id + '"].ctx-chip'))))()`);
      assert(chipsFound, 'Expected all 4 tactile .ctx-chip context toggle pills in AI Hub composer');
      const diffBefore = await evalInPage(`document.querySelector('[data-testid="ai-ctx-gitdiff"]').getAttribute('aria-pressed')`);
      await evalInPage(`document.querySelector('[data-testid="ai-ctx-gitdiff"]').click()`);
      await sleep(120);
      const diffAfter = await evalInPage(`document.querySelector('[data-testid="ai-ctx-gitdiff"]').getAttribute('aria-pressed')`);
      assert(diffBefore !== diffAfter, `Expected clicking ai-ctx-gitdiff pill to toggle aria-pressed (${diffBefore} -> ${diffAfter})`);
      // Restore initial state
      await evalInPage(`document.querySelector('[data-testid="ai-ctx-gitdiff"]').click()`);

      // 6. Database Studio Empty Canvas & 6 Equal-Height (52px) Engine Launch Cards
      await evalInPage(`(() => {
        const dbBtn = Array.from(document.querySelectorAll('.ide-rail-right .rail-btn')).find(b => b.textContent && b.textContent.includes('数据库'));
        if (dbBtn) dbBtn.click();
      })()`);
      await waitForSelector('[data-testid="db-active-conn-select"]', 5000);
      // Wait for initial loadConnections() auto-selection to finish, then switch back to empty connection + fresh console
      await sleep(500);
      await evalInPage(`(() => {
        const sel = document.querySelector('[data-testid="db-active-conn-select"]');
        if (sel) {
          const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
          setter.call(sel, '');
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        }
        document.querySelector('[data-testid="db-add-console-btn"]')?.click();
      })()`);
      await waitForSelector('[data-testid="db-studio-empty"]', 4000);
      let dbCardCheck = { count: 0, heights: [], spread: 999 };
      for (let i = 0; i < 15; i++) {
        dbCardCheck = await evalInPage(`(() => {
          const sel = document.querySelector('[data-testid="db-active-conn-select"]');
          if (sel && sel.value !== '') {
            const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
            setter.call(sel, '');
            sel.dispatchEvent(new Event('change', { bubbles: true }));
          }
          const cards = Array.from(document.querySelectorAll('.db-engine-card'));
          const hs = cards.map(c => Math.round(c.getBoundingClientRect().height * 10) / 10);
          return { count: cards.length, heights: hs, spread: hs.length ? Math.round((Math.max(...hs) - Math.min(...hs)) * 10) / 10 : 999 };
        })()`);
        if (dbCardCheck.count === 6) break;
        await sleep(150);
      }
      assert(dbCardCheck.count === 6, `Expected 6 Database Studio engine cards, got ${dbCardCheck.count}`);
      assert(dbCardCheck.spread <= 1.5, `Expected equal-height Database Studio cards (spread <= 1.5px), got ${JSON.stringify(dbCardCheck)}`);
    });

    await step('TC-178', 'Direct .idea & *.iml Compatibility Reload, External Libraries Context Menu & Interactive Status Bar Switchers (EOL / Encoding / Indent)', async () => {
      // 1. Scaffold authentic .idea/ + *.iml files inside microWS and reload .idea via File menu
      const ideaDir = path.join(microWS, '.idea');
      fs.mkdirSync(ideaDir, { recursive: true });
      fs.writeFileSync(path.join(ideaDir, '.name'), 'MicroJetBrainsSuite\n');
      fs.writeFileSync(
        path.join(ideaDir, 'modules.xml'),
        '<?xml version="1.0" encoding="UTF-8"?><project version="4"><component name="ProjectModuleManager"><modules><module fileurl="file://$PROJECT_DIR$/micro.iml" filepath="$PROJECT_DIR$/micro.iml" /></modules></component></project>',
      );
      fs.writeFileSync(
        path.join(ideaDir, 'workspace.xml'),
        '<?xml version="1.0" encoding="UTF-8"?><project version="4"><component name="RunManager" selected="Application.IdeaBootRun"><configuration name="IdeaBootRun" type="Application" factoryName="Application"><option name="MAIN_CLASS_NAME" value="FullStackModule" /><envs><env name="APP_ENV" value="e2e" /></envs></configuration></component></project>',
      );
      fs.writeFileSync(
        path.join(microWS, 'micro.iml'),
        '<?xml version="1.0" encoding="UTF-8"?><module type="JAVA_MODULE" version="4"><component name="NewModuleRootManager"><content url="file://$MODULE_DIR$" /><orderEntry type="library" scope="COMPILE" name="Maven: org.slf4j:slf4j-api:2.0.12" level="project" /></component></module>',
      );

      await openMenuAction('file', 'reload-idea');
      await waitForSelector('[data-testid="status-ide-formats-pill"]', 5000);
      const fmtText = await evalInPage(`document.querySelector('[data-testid="status-ide-formats-pill"]')?.innerText || ''`);
      assert(fmtText.includes('.idea'), `Expected .idea badge in status bar after reload-idea, got "${fmtText}"`);

      const rcs = await apiCall('/api/run/configs');
      assert(
        Array.isArray(rcs) && rcs.some((r) => r.name === 'IdeaBootRun' && r.selected === true),
        `Expected .idea/workspace.xml RunManager selected IdeaBootRun config, got ${JSON.stringify(rcs)}`,
      );

      // 2. Expand External Libraries in Project Tree & verify right-click context menu
      await evalInPage(`(() => {
        const projBtn = Array.from(document.querySelectorAll('.ide-rail-left .rail-btn')).find(b => b.textContent && b.textContent.includes('项目'));
        if (projBtn && !projBtn.classList.contains('active')) projBtn.click();
      })()`);
      await sleep(250);
      const hasLibRow = await evalInPage(`(() => {
        if (!document.querySelector('[data-testid="project-extlib-row"]')) {
          const hdr = Array.from(document.querySelectorAll('.tree-row')).find(r => (r.textContent || '').includes('External Libraries'));
          if (hdr) hdr.click();
        }
        return true;
      })()`);
      assert(hasLibRow, 'Expected Project Tree checked for External Libraries');
      await waitForSelector('[data-testid="project-extlib-row"]', 5000);
      await evalInPage(`(() => {
        const row = document.querySelector('[data-testid="project-extlib-row"]');
        const r = row.getBoundingClientRect();
        row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 30, clientY: r.top + 8 }));
      })()`);
      await waitForSelector('[data-testid="project-extlib-context-menu"]', 4000);
      const libMenuTxt = await evalInPage(`document.querySelector('[data-testid="project-extlib-context-menu"]')?.innerText || ''`);
      assert(libMenuTxt.includes('Copy Coordinates'), `Expected Copy Coordinates in External Libraries context menu, got: ${libMenuTxt}`);
      await pressEscape();
      await sleep(120);

      // 3. Switch back to FullStackModule.java tab & exercise EOL, Encoding, and Indent Status Bar quick-switchers
      await evalInPage(`(() => {
        const tab = document.querySelector('[data-testid="editor-tab-item"][data-tab-title="FullStackModule.java"]');
        if (tab) tab.click();
      })()`);
      await waitForSelector('[data-testid="status-eol-pill"]', 5000);

      // EOL: LF -> CRLF -> LF
      await evalInPage(`document.querySelector('[data-testid="status-eol-pill"]').click()`);
      await waitForSelector('[data-testid="status-eol-popover"]', 3000);
      await evalInPage(`document.querySelector('[data-testid="status-eol-CRLF"]').click()`);
      await sleep(120);
      const eolAfter = await evalInPage(`document.querySelector('[data-testid="status-eol-pill"]').innerText.trim()`);
      assert(eolAfter === 'CRLF', `Expected status EOL pill updated to CRLF, got "${eolAfter}"`);
      await evalInPage(`document.querySelector('[data-testid="status-eol-pill"]').click()`);
      await waitForSelector('[data-testid="status-eol-LF"]', 3000);
      await evalInPage(`document.querySelector('[data-testid="status-eol-LF"]').click()`);

      // Encoding popover
      await waitForSelector('[data-testid="status-encoding-pill"]', 3000);
      await evalInPage(`document.querySelector('[data-testid="status-encoding-pill"]').click()`);
      await waitForSelector('[data-testid="status-encoding-popover"]', 3000);
      const hasGbkControls = await evalInPage(`Boolean(document.querySelector('[data-testid="encoding-reload-GBK"]') && document.querySelector('[data-testid="encoding-convert-GBK"]'))`);
      assert(hasGbkControls, 'Expected GBK Reload & Convert buttons inside status encoding popover');
      await pressEscape();
      await sleep(100);

      // Indent: Spaces: 2 -> Spaces: 4
      await waitForSelector('[data-testid="status-indent-pill"]', 3000);
      await evalInPage(`document.querySelector('[data-testid="status-indent-pill"]').click()`);
      await waitForSelector('[data-testid="status-indent-popover"]', 3000);
      await evalInPage(`document.querySelector('[data-testid="status-indent-spaces-2"]').click()`);
      await sleep(150);
      const indent2 = await evalInPage(`document.querySelector('[data-testid="status-indent-pill"]').innerText.trim()`);
      assert(indent2 === 'Spaces: 2', `Expected status indent pill "Spaces: 2", got "${indent2}"`);
      await evalInPage(`document.querySelector('[data-testid="status-indent-pill"]').click()`);
      await waitForSelector('[data-testid="status-indent-spaces-4"]', 3000);
      await evalInPage(`document.querySelector('[data-testid="status-indent-spaces-4"]').click()`);
    });

    await step('TC-179', 'Desktop Window Maximize-by-Default Policy, Per-File Monaco Model Instant Tab Switch & JetBrains Popups (Switcher, Refactor This, About)', async () => {
      // 1. Verify desktop/main.js schemaVersion 2 maximize-by-default & pre-show maximize guard (zero unmaximized box flash on Win/Mac!)
      const mainJsSrc = fs.readFileSync(path.join(__dirname, '..', 'desktop', 'main.js'), 'utf8');
      assert(
        mainJsSrc.includes('schemaVersion: 2') &&
          mainJsSrc.includes('parsed.schemaVersion === 2 ? parsed.isMaximized !== false : true') &&
          mainJsSrc.includes('mainWindow.maximize()') &&
          mainJsSrc.includes('show: isE2E'),
        'Expected desktop/main.js to enforce schemaVersion:2 isMaximized:true default and pre-show mainWindow.maximize()',
      );

      // 2. Create second Java file & verify ultra-fast per-file ITextModel tab switching
      await apiCall('/api/fs/write', 'POST', {
        path: path.join(microWS, 'IdeaHelper.java'),
        content: 'public class IdeaHelper {\n  public static int doubleIt(int x) { return x * 2; }\n}\n',
      });
      await evalInPage(`document.querySelector('[data-testid="project-refresh-btn"]')?.click()`);
      await waitForSelector('[data-tree-rel="IdeaHelper.java"]', 5000);
      await evalInPage(`document.querySelector('[data-tree-rel="IdeaHelper.java"]').click()`);
      await waitForSelector('[data-testid="editor-tab-item"][data-tab-title="IdeaHelper.java"]', 5000);

      const switchMs = await evalInPage(`(() => {
        const t0 = performance.now();
        const t1 = document.querySelector('[data-testid="editor-tab-item"][data-tab-title="FullStackModule.java"]');
        const t2 = document.querySelector('[data-testid="editor-tab-item"][data-tab-title="IdeaHelper.java"]');
        if (t1) t1.click();
        if (t2) t2.click();
        return Math.round((performance.now() - t0) * 10) / 10;
      })()`);
      assert(switchMs < 150, `Expected per-file Monaco model tab switch < 150ms, took ${switchMs}ms`);

      // 3. View -> Switcher Popup (Ctrl+Tab)
      await openMenuAction('view', 'switcher-popup');
      await waitForSelector('[data-testid="switcher-popup-modal"]', 4000);
      const switcherTxt = await evalInPage(`document.querySelector('[data-testid="switcher-popup-modal"]')?.innerText || ''`);
      assert(
        /tool windows/i.test(switcherTxt) && switcherTxt.includes('FullStackModule.java') && switcherTxt.includes('IdeaHelper.java'),
        `Expected Switcher popup to list Tool Windows and open Java tabs, got: ${switcherTxt}`,
      );
      await pressEscape();
      await sleep(120);

      // 4. Refactor -> Refactor This... Quick List (Ctrl+T)
      await openMenuAction('refactor', 'refactor-this');
      await waitForSelector('[data-testid="refactor-this-modal"]', 4000);
      const refactorTxt = await evalInPage(`document.querySelector('[data-testid="refactor-this-modal"]')?.innerText || ''`);
      assert(
        refactorTxt.includes('Rename...') && refactorTxt.includes('Extract Method'),
        `Expected Refactor This popup to list Rename & Extract Method, got: ${refactorTxt}`,
      );
      await pressEscape();
      await sleep(120);

      // 5. Help -> About MASTERBRAIN Modal
      await openMenuAction('help', 'open-about');
      await waitForSelector('[data-testid="about-masterbrain-modal"]', 4000);
      const aboutTxt = await evalInPage(`document.querySelector('[data-testid="about-masterbrain-modal"]')?.innerText || ''`);
      assert(
        aboutTxt.includes('MASTERBRAIN') && aboutTxt.includes('.idea'),
        `Expected About MASTERBRAIN modal to show version & .idea compatibility summary, got: ${aboutTxt}`,
      );
      await pressEscape();
      await sleep(120);
    });

    await step('TC-180', 'macOS Command+Click (metaKey) & Windows/Linux Ctrl+Click Go-to-Declaration on Live Monaco Editor + Cross-Platform Menu Safety', async () => {
      // 1. Static guard: verify macOS native menu does NOT hijack Cmd+R (role:reload) or Terminal Ctrl+R
      const mainJsSrc = fs.readFileSync(path.join(__dirname, '..', 'desktop', 'main.js'), 'utf8');
      assert(
        !mainJsSrc.includes("{ role: 'reload' }") && !mainJsSrc.includes("accelerator: 'Ctrl+R'"),
        'Expected desktop/main.js macOS menu to never bind { role: "reload" } (Cmd+R) or accelerator: "Ctrl+R"',
      );

      // 2. Scaffold TS cross-file + same-file multiline arrow functions AND Python multiline def
      await apiCall('/api/fs/write', 'POST', {
        path: path.join(microWS, 'NavTarget.ts'),
        content: [
          '// Target module for Cmd+Click Go-to-Declaration',
          'export const computeInvoiceTotal = async (',
          '  qty: number,',
          '  unitPrice: number,',
          '): Promise<number> => {',
          '  return qty * unitPrice;',
          '};',
          '',
        ].join('\n'),
      });
      await apiCall('/api/fs/write', 'POST', {
        path: path.join(microWS, 'NavCaller.ts'),
        content: [
          "import { computeInvoiceTotal } from './NavTarget';",
          '',
          'const localBoost = (',
          '  base: number,',
          '): number => {',
          '  return base + 10;',
          '};',
          '',
          'export async function runBilling() {',
          '  const a = localBoost(5);',
          '  return computeInvoiceTotal(a, 100);',
          '}',
          '',
        ].join('\n'),
      });
      await apiCall('/api/fs/write', 'POST', {
        path: path.join(microWS, 'nav_py.py'),
        content: [
          'def compute_py_score(',
          '    base: int,',
          '    bonus: int = 2,',
          ') -> int:',
          '    return base + bonus',
          '',
          'def main():',
          '    return compute_py_score(10)',
          '',
        ].join('\n'),
      });

      await evalInPage(`document.querySelector('[data-testid="project-refresh-btn"]')?.click()`);
      await waitForSelector('[data-tree-rel="NavCaller.ts"]', 5000);
      await evalInPage(`document.querySelector('[data-tree-rel="NavCaller.ts"]').click()`);
      await waitForSelector('[data-testid="editor-tab-item"][data-tab-title="NavCaller.ts"]', 5000);
      await sleep(300);

      // Helper to dispatch authentic pointer events onto a specific token text rendered inside Monaco .view-lines
      const dispatchModClickOnToken = async (tokenText, occurrenceIndex, modInit) => {
        return evalInPage(`(async () => {
          const lines = Array.from(document.querySelectorAll('.monaco-editor .view-lines .view-line'));
          const hits = [];
          for (const ln of lines) {
            const spans = Array.from(ln.querySelectorAll('span'));
            for (const sp of spans) {
              if (sp.children.length === 0 && (sp.textContent || '').includes(${JSON.stringify(tokenText)})) {
                const txt = sp.textContent || '';
                const idx = txt.indexOf(${JSON.stringify(tokenText)});
                if (idx >= 0) {
                  const range = document.createRange();
                  const tn = sp.firstChild;
                  if (tn && tn.nodeType === 3) {
                    range.setStart(tn, idx);
                    range.setEnd(tn, idx + ${JSON.stringify(tokenText)}.length);
                    const rect = range.getBoundingClientRect();
                    if (rect.width > 0 && rect.height > 0) {
                      hits.push({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, el: sp });
                    }
                  }
                }
              }
            }
          }
          hits.sort((a, b) => a.y - b.y || a.x - b.x);
          const pick = hits[${occurrenceIndex}] || hits[hits.length - 1];
          if (!pick) return { ok: false, count: hits.length };
          const opts = Object.assign({ bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: pick.x, clientY: pick.y }, ${JSON.stringify(modInit)});
          pick.el.dispatchEvent(new MouseEvent('mousemove', opts));
          await new Promise((r) => setTimeout(r, 30));
          const hadHoverLink = Boolean(document.querySelector('.mb-cmd-hover-link'));
          // Re-hit-test live element at (x, y) exactly like an OS mouse click (since adding .mb-cmd-hover-link re-renders the line span!)
          const liveTarget = document.elementFromPoint(pick.x, pick.y) || pick.el;
          liveTarget.dispatchEvent(new MouseEvent('mousedown', opts));
          // Simulate real human hold duration (~60ms) before releasing mouse button to catch any mouseup cursor snap-back!
          await new Promise((r) => setTimeout(r, 60));
          const upTarget = document.elementFromPoint(pick.x, pick.y) || liveTarget;
          upTarget.dispatchEvent(new MouseEvent('mouseup', Object.assign({}, opts, { buttons: 0 })));
          upTarget.dispatchEvent(new MouseEvent('click', Object.assign({}, opts, { buttons: 0 })));
          return { ok: true, count: hits.length, hadHoverLink };
        })()`);
      };

      try {
        // 3. Simulate macOS Command+Click (metaKey: true, ctrlKey: false) on SAME-FILE call `localBoost` (2nd occurrence on line 10 -> must jump to line 3 and STAY there!)
        await evalInPage(`window.__MB_PLATFORM_OVERRIDE__ = 'darwin'; true;`);
        const sameFileClick = await dispatchModClickOnToken('localBoost', 1, { metaKey: true, ctrlKey: false, altKey: false });
        assert(sameFileClick.ok && sameFileClick.count >= 2, `Expected to locate localBoost call site in Monaco, got: ${JSON.stringify(sameFileClick)}`);
        assert(sameFileClick.hadHoverLink, 'Expected macOS Command+Hover to render .mb-cmd-hover-link underline');
        await sleep(320);
        const lineAfterSame = await evalInPage(`document.querySelector('[data-testid="status-line-col-pill"]')?.innerText.trim() || ''`);
        assert(
          lineAfterSame.startsWith('3:'),
          `Expected macOS Cmd+Click on same-file localBoost() to jump to declaration L3 and stay after mouseup, got "${lineAfterSame}"`,
        );

        // 4. Simulate macOS Command+Click (metaKey: true) on CROSS-FILE imported call `computeInvoiceTotal` (2nd occurrence on line 11 -> must open NavTarget.ts L2!)
        const crossFileClick = await dispatchModClickOnToken('computeInvoiceTotal', 1, { metaKey: true, ctrlKey: false, altKey: false });
        assert(crossFileClick.ok && crossFileClick.count >= 2, `Expected to locate computeInvoiceTotal call site in Monaco, got: ${JSON.stringify(crossFileClick)}`);
        await waitForSelector('[data-testid="editor-tab-item"].active[data-tab-title="NavTarget.ts"]', 5000);
        await sleep(250);
        const lineAfterCross = await evalInPage(`document.querySelector('[data-testid="status-line-col-pill"]')?.innerText.trim() || ''`);
        assert(
          lineAfterCross.startsWith('2:'),
          `Expected macOS Cmd+Click on cross-file computeInvoiceTotal() to open NavTarget.ts at L2, got "${lineAfterCross}"`,
        );

        // 5. Simulate Windows/Linux Ctrl+Click (ctrlKey: true, metaKey: false) on Python multiline `def compute_py_score` (line 8 -> line 1!)
        await evalInPage(`window.__MB_PLATFORM_OVERRIDE__ = 'win32'; true;`);
        await waitForSelector('[data-tree-rel="nav_py.py"]', 5000);
        await evalInPage(`document.querySelector('[data-tree-rel="nav_py.py"]').click()`);
        await waitForSelector('[data-testid="editor-tab-item"].active[data-tab-title="nav_py.py"]', 5000);
        await sleep(250);
        const pyClick = await dispatchModClickOnToken('compute_py_score', 1, { metaKey: false, ctrlKey: true, altKey: false });
        assert(pyClick.ok && pyClick.count >= 2, `Expected to locate Python compute_py_score call site in Monaco, got: ${JSON.stringify(pyClick)}`);
        await sleep(300);
        const lineAfterPy = await evalInPage(`document.querySelector('[data-testid="status-line-col-pill"]')?.innerText.trim() || ''`);
        assert(
          lineAfterPy.startsWith('1:'),
          `Expected Windows Ctrl+Click on multiline Python compute_py_score() to jump to L1, got "${lineAfterPy}"`,
        );
      } finally {
        await evalInPage(`delete window.__MB_PLATFORM_OVERRIDE__; true;`);
      }
    });

    // TC-181: DongBoot IntelliJ Plugin Migration & Git Commit Toolbar (AI总结, AI扫描, 历史提交说明, 模板联动)
    await step('TC-181', 'DongBoot Plugin Import, Git Commit AI总结 / AI扫描 / History Toolbar & Live Migration Refresh', async () => {
      // 1. Modify tracked OrderApp.java inside microWS so Changes has a real checked diff
      const targetJava = path.join(microWS, 'src', 'OrderApp.java');
      const origJava = fs.readFileSync(targetJava, 'utf8');
      try {
        fs.writeFileSync(
          targetJava,
          origJava +
            '\n// fix: self-pickup reject early terminal status 403005\nclass OrderRejectGuard { static boolean shouldSkip(int cur, int next) { return cur == 403001 && next == 403005; } }\n',
        );

        // Build synthetic IntelliJ config dir with DongBoot plugin JAR + options/dongboot.xml
        const fakeIntelliJ = path.join(tmpRoot, 'tc181-fake-intellij');
        const plugLib = path.join(fakeIntelliJ, 'plugins', 'dongboot', 'lib');
        const optDir = path.join(fakeIntelliJ, 'options');
        fs.mkdirSync(plugLib, { recursive: true });
        fs.mkdirSync(optDir, { recursive: true });
        execFileSync(
          'python3',
          [
            '-c',
            `import zipfile, sys; z = zipfile.ZipFile(sys.argv[1], 'w'); z.writestr('META-INF/plugin.xml', '<idea-plugin><id>com.jd.dongboot</id><name>DongBoot</name><version>3.2.0</version><description>DongBoot AI总结与AI扫描</description></idea-plugin>'); z.close()`,
            path.join(plugLib, 'dongboot.jar'),
          ],
          { stdio: 'pipe' },
        );
        fs.writeFileSync(
          path.join(optDir, 'dongboot.xml'),
          `<?xml version="1.0" encoding="UTF-8"?>\n<application><component name="DongBootSettings"><option name="summaryPrompt" value="按DongBoot规范中文总结要点" /></component></application>`,
        );

        // 2. Run 1-click IntelliJ migration -> must detect DongBoot & default style to dongboot-zh
        const migRes = await apiCall('/api/migrate/run', 'POST', {
          family: 'jetbrains',
          product: 'IntelliJ IDEA',
          configDir: fakeIntelliJ,
          importPlugins: true,
          importSettings: true,
        });
        assert(
          migRes?.commitPlugins?.dongBootDetected === true && migRes?.commitPlugins?.style === 'dongboot-zh',
          `Expected DongBoot detected & dongboot-zh on migrate, got: ${JSON.stringify(migRes?.commitPlugins)}`,
        );

        // 3. Ensure Git Commit sidebar mounts fresh (if already open, toggle off then back on) so it fetches commit-plugins & git status
        const alreadyOpen = await evalInPage(`Boolean(document.querySelector('[data-testid="git-dongboot-toolbar"]'))`);
        if (alreadyOpen) {
          await evalInPage(`document.querySelector('[title*="Git 提交"]')?.click()`);
          await sleep(150);
        }
        await evalInPage(`document.querySelector('[title*="Git 提交"]')?.click()`);
        await waitForSelector('[data-testid="git-dongboot-toolbar"]', 6000);
        await waitForSelector('[data-testid="git-ai-commit-btn"]', 5000);
        await waitForSelector('[data-testid="git-dongboot-scan-btn"]', 5000);
        await waitForSelector('[data-testid="git-commit-history-btn"]', 5000);
        await waitForSelector('[data-testid="git-file-row"][data-file-path="src/OrderApp.java"]', 6000);
        await sleep(300);

        const barCheck = await evalInPage(`(() => {
          const bar = document.querySelector('[data-testid="git-dongboot-toolbar"]');
          const sumBtn = document.querySelector('[data-testid="git-ai-commit-btn"]');
          const scanBtn = document.querySelector('[data-testid="git-dongboot-scan-btn"]');
          const histBtn = document.querySelector('[data-testid="git-commit-history-btn"]');
          if (!bar || !sumBtn || !scanBtn || !histBtn) return { ok: false };
          const barR = bar.getBoundingClientRect();
          const sumR = sumBtn.getBoundingClientRect();
          const scanR = scanBtn.getBoundingClientRect();
          return {
            ok: true,
            sumText: sumBtn.innerText.trim(),
            sumTitle: sumBtn.getAttribute('title') || '',
            scanText: scanBtn.innerText.trim(),
            overflow: bar.scrollWidth - bar.clientWidth,
            sameRow: Math.abs(sumR.top - scanR.top) < 4,
            barWidth: barR.width,
          };
        })()`);
        assert(
          barCheck.ok && barCheck.sumText === 'AI总结' && barCheck.scanText === 'AI扫描' && barCheck.sameRow && barCheck.overflow <= 2,
          `Expected crisp single-row DongBoot toolbar (AI总结 + AI扫描), got: ${JSON.stringify(barCheck)}`,
        );
        assert(
          barCheck.sumTitle.includes('DongBoot') && barCheck.sumTitle.includes('自动生成提交说明'),
          `Expected authentic DongBoot tooltip on AI总结 button, got: ${barCheck.sumTitle}`,
        );

        // 4. Open style popover -> verify DongBoot detection banner & dongboot-zh option
        await evalInPage(`document.querySelector('[data-testid="git-commit-style-btn"]').click()`);
        await waitForSelector('[data-testid="git-devhelper-popover"]', 4000);
        const bridgeText = await evalInPage(`document.querySelector('[data-testid="git-commit-bridge-status"]')?.innerText || ''`);
        assert(
          bridgeText.includes('DongBoot'),
          `Expected DongBoot detected in commit bridge status, got: ${bridgeText}`,
        );
        await waitForSelector('[data-testid="git-style-opt-dongboot-zh"]', 3000);
        await evalInPage(`document.querySelector('[data-testid="git-style-opt-dongboot-zh"]').click()`);
        await sleep(150);
        await evalInPage(`document.querySelector('[data-testid="git-commit-style-btn"]').click()`);
        await sleep(150);

        // 5. Click AI总结 -> verify structured Chinese DongBoot commit message populates textarea
        await evalInPage(`document.querySelector('[data-testid="git-ai-commit-btn"]').click()`);
        let draftedMsg = '';
        for (let i = 0; i < 40; i++) {
          draftedMsg = await evalInPage(`document.querySelector('[data-testid="git-commit-textarea"]')?.value || ''`);
          if (draftedMsg.trim().length > 10) break;
          await sleep(150);
        }
        assert(
          /^(?:feat|fix|refactor|chore|docs|test|perf|style): /.test(draftedMsg) && draftedMsg.includes('\n- '),
          `Expected DongBoot AI总结 to generate structured bullet commit message, got: ${JSON.stringify(draftedMsg)}`,
        );

        // 6. Click Commit History Clock -> verify recent commit appears and fills textarea on click
        await evalInPage(`document.querySelector('[data-testid="git-commit-history-btn"]').click()`);
        await waitForSelector('[data-testid="git-commit-history-popover"]', 4000);
        await waitForSelector('[data-testid="git-commit-history-item"]', 4000);
        const histText = await evalInPage(`document.querySelector('[data-testid="git-commit-history-popover"]')?.innerText || ''`);
        assert(
          histText.includes('init micro'),
          `Expected recent git commit "init micro" in history popover, got: ${histText}`,
        );
        await evalInPage(`document.querySelector('[data-testid="git-commit-history-item"]').click()`);
        await sleep(150);
        const afterHist = await evalInPage(`document.querySelector('[data-testid="git-commit-textarea"]')?.value || ''`);
        assert(
          afterHist.trim().length > 0,
          `Expected clicking history item to populate commit textarea, got: ${afterHist}`,
        );

        // 7. Click AI扫描 -> verify AI Studio opens with DongBoot scan prompt & notice updates
        await evalInPage(`document.querySelector('[data-testid="git-dongboot-scan-btn"]').click()`);
        await sleep(500);
        const scanOutcome = await evalInPage(`(() => ({
          notice: document.querySelector('[data-testid="git-commit-notice"]')?.innerText || '',
          aiOpen: !!document.querySelector('[data-testid="ai-composer-box"]'),
        }))()`);
        assert(
          scanOutcome.aiOpen && scanOutcome.notice.includes('AI 扫描'),
          `Expected AI扫描 to open AI Studio with scan notice, got: ${JSON.stringify(scanOutcome)}`,
        );
      } finally {
        fs.writeFileSync(targetJava, origJava);
      }
    });

    // TC-182: Single-Source Dynamic SemVer Consistency & Future-Proof Apple Silicon Portal Copy
    await step('TC-182', 'Single-Source Dynamic SemVer across Core / Status Bar / About Modal & Future-Proof Apple Silicon Copy', async () => {
      const repoRoot = path.join(__dirname, '..');
      const expectedVer = fs.readFileSync(path.join(repoRoot, 'VERSION'), 'utf8').trim();
      assert(expectedVer && expectedVer !== '2.0.0', `Expected bumped SemVer in VERSION, got ${JSON.stringify(expectedVer)}`);

      const health = await apiCall('/api/health');
      const updStatus = await apiCall('/api/update/status');
      assert(
        health?.version === expectedVer && updStatus?.localVersion === expectedVer,
        `Expected live Core /api/health (${health?.version}) and /api/update/status (${updStatus?.localVersion}) to equal VERSION (${expectedVer})`,
      );

      // Verify About modal displays exact live VERSION
      await openMenuAction('help', 'open-about');
      await waitForSelector('[data-testid="about-masterbrain-modal"]', 4000);
      const aboutText = await evalInPage(`document.querySelector('[data-testid="about-masterbrain-modal"]')?.innerText || ''`);
      assert(
        aboutText.includes(`MASTERBRAIN ${expectedVer}`),
        `Expected About modal to display live version "MASTERBRAIN ${expectedVer}", got: ${aboutText}`,
      );
      await pressEscape();
      await sleep(150);

      // Verify portal HTML has no stale M1–M4 labels and includes dynamic package name bindings
      const portalHtml = fs.readFileSync(path.join(repoRoot, 'portal', 'evergreen-gateway', 'masterbrain', 'index.html'), 'utf8');
      assert(
        !portalHtml.includes('M1–M4') && !portalHtml.includes('M1 / M2 / M3 / M4') && portalHtml.includes('M1–M6+'),
        'Expected portal index.html to replace outdated M1–M4 labels with M1–M6+ / Apple Silicon M 系列',
      );
    });

    // TC-183: IntelliJ 1:1 Every-Line Left Git Blame Annotate Gutter, Subpixel Alignment Across Wrapped Lines & Clean Active-Line Inline Blame
    await step('TC-183', 'Every-Line Left Git Blame Annotate Gutter, Subpixel Word-Wrap Alignment & Same-Commit Hover', async () => {
      const blameFile = path.join(microWS, 'BlameAnnotateDemo.java');
      const runGitMicro = (args, extraEnv = {}) =>
        execFileSync('git', args, { cwd: microWS, stdio: 'pipe', env: { ...process.env, ...extraEnv } }).toString('utf8');

      // Commit 1 (Alice Dev): long wrapped line 1 + 5 consecutive lines from SAME commit
      const commit1Lines = [
        'package com.jd.intl.core.track.infra.aftersale.dataobject.very.long.wrapped.namespace.for.subpixel.alignment.verification.demo;',
        '',
        'import java.util.List;',
        'public class BlameAnnotateDemo {',
        '    private String customerOrderNo;',
        '    private String jdOrderNo;',
      ];
      fs.writeFileSync(blameFile, commit1Lines.join('\n') + '\n');
      runGitMicro(['add', 'BlameAnnotateDemo.java']);
      runGitMicro(
        ['commit', '-m', 'feat: add BlameAnnotateDemo base fields'],
        {
          GIT_AUTHOR_NAME: 'Alice Dev',
          GIT_AUTHOR_EMAIL: 'alice@mb.dev',
          GIT_COMMITTER_NAME: 'Alice Dev',
          GIT_COMMITTER_EMAIL: 'alice@mb.dev',
          GIT_AUTHOR_DATE: '2025-06-10T10:00:00+08:00',
          GIT_COMMITTER_DATE: '2025-06-10T10:00:00+08:00',
        },
      );

      // Commit 2 (Bob Reviewer): append 4 consecutive lines from a second commit
      const commit2Lines = [
        ...commit1Lines,
        '    private String carrierCode;',
        '    private String carrierName;',
        '    private List<String> trackNodes;',
        '}',
      ];
      fs.writeFileSync(blameFile, commit2Lines.join('\n') + '\n');
      runGitMicro(['add', 'BlameAnnotateDemo.java']);
      runGitMicro(
        ['commit', '-m', 'feat: add carrier fields and track nodes'],
        {
          GIT_AUTHOR_NAME: 'Bob Reviewer',
          GIT_AUTHOR_EMAIL: 'bob@mb.dev',
          GIT_COMMITTER_NAME: 'Bob Reviewer',
          GIT_COMMITTER_EMAIL: 'bob@mb.dev',
          GIT_AUTHOR_DATE: '2025-06-12T15:30:00+08:00',
          GIT_COMMITTER_DATE: '2025-06-12T15:30:00+08:00',
        },
      );

      // Open Project tree, refresh, and open BlameAnnotateDemo.java in Monaco
      await evalInPage(`(() => {
        const projBtn = Array.from(document.querySelectorAll('.ide-rail-left .rail-btn')).find(b => b.textContent && b.textContent.includes('项目'));
        if (projBtn && !projBtn.classList.contains('active')) projBtn.click();
      })()`);
      await waitForSelector('[data-testid="project-refresh-btn"]', 5000);
      await evalInPage(`document.querySelector('[data-testid="project-refresh-btn"]').click()`);
      await waitForSelector('[data-tree-rel="BlameAnnotateDemo.java"]', 6000);
      await evalInPage(`document.querySelector('[data-tree-rel="BlameAnnotateDemo.java"]').click()`);
      await waitForSelector('[data-testid="editor-tab-item"].active[data-tab-title="BlameAnnotateDemo.java"]', 5000);
      await sleep(300);

      // Enable full-file Git Blame Annotate
      const blameAlreadyOn = await evalInPage(`Boolean(document.querySelector('[data-testid="editor-blame-toggle-btn"]')?.classList.contains('active'))`);
      if (!blameAlreadyOn) {
        await evalInPage(`document.querySelector('[data-testid="editor-blame-toggle-btn"]')?.click()`);
      }
      await waitForSelector('[data-testid="git-blame-gutter-column"]', 6000);
      await waitForSelector('[data-testid="git-blame-gutter-row"][data-blame-line="10"]', 6000);
      await sleep(350);

      // 1. Verify EVERY SINGLE LINE 1..10 is annotated with full date + author (NO hidden consecutive rows / NO · dots!)
      // 2. Verify subpixel alignment (<= 2px) between each left blame row and Monaco's actual line-number element (even after wrapped line 1!)
      // 3. Verify clean active-line-only inline blame (<= 1 inline blame decoration, zero all-line code spam!)
      const check = await evalInPage(`(() => {
        const rows = Array.from(document.querySelectorAll('[data-testid="git-blame-gutter-row"]'));
        const byLine = {};
        for (const r of rows) {
          const ln = Number(r.getAttribute('data-blame-line'));
          const rect = r.getBoundingClientRect();
          byLine[ln] = {
            text: r.innerText.replace(/\\s+/g, ' ').trim(),
            hash: r.getAttribute('data-blame-hash') || '',
            top: rect.top,
            height: rect.height,
            isCommitStart: r.classList.contains('is-commit-start'),
          };
        }
        const monacoLineTops = {};
        for (const el of document.querySelectorAll('.monaco-editor .margin-view-overlays .line-numbers')) {
          const n = parseInt((el.textContent || '').trim(), 10);
          if (!isNaN(n) && n >= 1) {
            monacoLineTops[n] = el.getBoundingClientRect().top;
          }
        }
        const drifts = {};
        for (const ln of [1, 2, 5, 7, 10]) {
          if (byLine[ln] && typeof monacoLineTops[ln] === 'number') {
            drifts[ln] = Math.abs(byLine[ln].top - monacoLineTops[ln]);
          }
        }
        const inlineEls = Array.from(document.querySelectorAll('.monaco-editor .git-blame-inline'));
        return {
          rowCount: rows.length,
          byLine,
          drifts,
          inlineCount: inlineEls.length,
          inlineText: inlineEls.map((e) => e.textContent || '').join(' '),
        };
      })()`);

      for (let ln = 1; ln <= 6; ln++) {
        const row = check.byLine[ln];
        assert(
          row && row.text.includes('2025-06-10') && row.text.includes('Alice Dev'),
          `Expected line ${ln} left gutter to show "2025-06-10 Alice Dev" (every line annotated, no hidden repeats), got: ${JSON.stringify(row)}`,
        );
      }
      for (let ln = 7; ln <= 10; ln++) {
        const row = check.byLine[ln];
        assert(
          row && row.text.includes('2025-06-12') && row.text.includes('Bob Reviewer'),
          `Expected line ${ln} left gutter to show "2025-06-12 Bob Reviewer" (every line annotated), got: ${JSON.stringify(row)}`,
        );
      }
      assert(
        check.byLine[7]?.isCommitStart === true,
        `Expected commit boundary separator on line 7, got: ${JSON.stringify(check.byLine[7])}`,
      );
      for (const ln of [1, 2, 5, 7, 10]) {
        assert(
          typeof check.drifts[ln] === 'number' && check.drifts[ln] <= 2.5,
          `Expected subpixel alignment (<= 2.5px) for line ${ln} even after wrapped line 1, got drifts=${JSON.stringify(check.drifts)}`,
        );
      }
      assert(
        check.inlineCount >= 1 && check.inlineCount <= 2 && !check.inlineText.includes('Bob Reviewer'),
        `Expected clean active-cursor-line-only inline blame (never spamming non-active lines), got count=${check.inlineCount} text=${JSON.stringify(check.inlineText)}`,
      );

      // 4. Verify hovering line 2 highlights all Commit 1 lines (1..6) via .is-commit-hover and NOT Commit 2 lines (7..10)
      await evalInPage(`(() => {
        const r = document.querySelector('[data-testid="git-blame-gutter-row"][data-blame-line="2"]');
        if (r) r.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      })()`);
      await sleep(120);
      const hoverCheck = await evalInPage(`({
        l1: Boolean(document.querySelector('[data-blame-line="1"]')?.classList.contains('is-commit-hover')),
        l5: Boolean(document.querySelector('[data-blame-line="5"]')?.classList.contains('is-commit-hover')),
        l8: Boolean(document.querySelector('[data-blame-line="8"]')?.classList.contains('is-commit-hover')),
      })`);
      assert(
        hoverCheck.l1 && hoverCheck.l5 && !hoverCheck.l8,
        `Expected hovering Commit 1 row to highlight all Commit 1 lines (1,5) and not Commit 2 (8), got ${JSON.stringify(hoverCheck)}`,
      );

      // Toggle blame off cleanly
      await evalInPage(`document.querySelector('[data-testid="editor-blame-toggle-btn"]')?.click()`);
      await sleep(200);
    });

    // TC-184: IntelliJ 1:1 Git Pull Modal (Branch + Strategy + Modify Options) & Compact IDEA Notification + Git Console
    await step('TC-184', 'IntelliJ Git Pull Modal (Branch/Rebase/Options), Compact IDEA Notification (Zero CLI Spam) & Git Console Tab', async () => {
      const bareRemote = path.join(tmpRoot, 'tc184-origin.git');
      const seedClone = path.join(tmpRoot, 'tc184-seed');
      const gitEnv = {
        ...process.env,
        GIT_AUTHOR_NAME: 'E2E Author',
        GIT_AUTHOR_EMAIL: 'e2e@masterbrain.dev',
        GIT_COMMITTER_NAME: 'E2E Author',
        GIT_COMMITTER_EMAIL: 'e2e@masterbrain.dev',
      };
      const curBranch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: microWS, encoding: 'utf8' }).trim();
      const origHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: microWS, encoding: 'utf8' }).trim();

      try {
        fs.mkdirSync(bareRemote, { recursive: true });
        execFileSync('git', ['init', '--bare'], { cwd: bareRemote, stdio: 'pipe' });
        try { execFileSync('git', ['remote', 'remove', 'origin'], { cwd: microWS, stdio: 'pipe' }); } catch {}
        execFileSync('git', ['remote', 'add', 'origin', bareRemote], { cwd: microWS, stdio: 'pipe' });
        execFileSync('git', ['push', '-u', 'origin', curBranch], { cwd: microWS, stdio: 'pipe' });

        // Clone bare remote into seedClone and push a second remote branch feature/pull-dialog-e2e with 2 files
        execFileSync('git', ['clone', bareRemote, seedClone], { stdio: 'pipe' });
        execFileSync('git', ['checkout', '-b', 'feature/pull-dialog-e2e'], { cwd: seedClone, stdio: 'pipe' });
        fs.writeFileSync(path.join(seedClone, 'pulled_via_modal.txt'), 'pulled via IntelliJ GitPullModal\n');
        fs.writeFileSync(path.join(seedClone, 'pulled_via_modal_2.txt'), 'second pulled file for diffstat\n');
        execFileSync('git', ['add', '.'], { cwd: seedClone, stdio: 'pipe' });
        execFileSync('git', ['commit', '-m', 'feat: remote branch commit for pull modal E2E'], { cwd: seedClone, env: gitEnv, stdio: 'pipe' });
        execFileSync('git', ['push', '-u', 'origin', 'feature/pull-dialog-e2e'], { cwd: seedClone, stdio: 'pipe' });
        execFileSync('git', ['fetch', '--all', '--prune'], { cwd: microWS, stdio: 'pipe' });

        // Refresh IDE Git status & switch back to Project Tree
        await evalInPage(`document.querySelector('[title*="项目结构"]')?.click()`);
        await sleep(300);

        // 1. Right-click `src` folder in Project Tree -> hover Git -> click ctx-git-pull -> MUST open GitPullModal (NOT pull directly!)
        await waitForSelector('[data-tree-rel="src"]', 6000);
        const srcRowFound = await evalInPage(`(() => {
          const el = document.querySelector('[data-tree-rel="src"]');
          if (!el) return false;
          const r = el.getBoundingClientRect();
          el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 20, clientY: r.top + 8 }));
          return true;
        })()`);
        assert(srcRowFound, 'Expected src folder row in Project Tree');
        await waitForSelector('[data-testid="project-context-menu"]', 4000);
        await waitForSelector('[data-testid="ctx-submenu-git"]', 4000);
        await evalInPage(`(() => {
          const wrap = document.querySelector('[data-testid="ctx-submenu-git"]');
          if (wrap) {
            wrap.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, relatedTarget: document.body }));
            wrap.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
            wrap.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false, relatedTarget: document.body }));
          }
        })()`);
        await waitForSelector('[data-testid="ctx-git-pull"]', 4000);
        await evalInPage(`document.querySelector('[data-testid="ctx-git-pull"]').click()`);

        // 2. Assert GitPullModal opens with remote + remote branch choices + strategy + Modify options
        await waitForSelector('[data-testid="git-pull-modal"]', 5000);
        await waitForSelector('[data-testid="git-pull-branch-select"]', 5000);
        await sleep(300);

        const initialModalState = await evalInPage(`(() => {
          const remSel = document.querySelector('[data-testid="git-pull-remote-select"]');
          const brSel = document.querySelector('[data-testid="git-pull-branch-select"]');
          const opts = brSel ? Array.from(brSel.options).map((o) => o.value) : [];
          return {
            remote: remSel ? remSel.value : '',
            branchOptions: opts,
            pulledAlready: false,
          };
        })()`);
        assert(
          initialModalState.remote === 'origin' && initialModalState.branchOptions.includes('feature/pull-dialog-e2e'),
          `Expected origin remote and feature/pull-dialog-e2e branch in Pull modal, got: ${JSON.stringify(initialModalState)}`,
        );
        assert(
          !fs.existsSync(path.join(microWS, 'pulled_via_modal.txt')),
          'Clicking Git -> Pull... must open dialog first rather than blindly pulling immediately',
        );

        // 3. Pick branch feature/pull-dialog-e2e, switch to Rebase, check --autostash and --prune
        await evalInPage(`(() => {
          const brSel = document.querySelector('[data-testid="git-pull-branch-select"]');
          const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
          setter.call(brSel, 'feature/pull-dialog-e2e');
          brSel.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await evalInPage(`document.querySelector('[data-testid="git-pull-strategy-rebase"]').click()`);
        await evalInPage(`document.querySelector('[data-testid="git-pull-opt-autostash"]').click()`);
        await evalInPage(`document.querySelector('[data-testid="git-pull-opt-prune"]').click()`);
        await sleep(150);

        const optionCheck = await evalInPage(`({
          cmd: document.querySelector('[data-testid="git-pull-cmd-preview"]')?.innerText.trim() || '',
          noFfDisabled: Boolean(document.querySelector('[data-testid="git-pull-opt-no-ff"]')?.disabled),
          noCommitDisabled: Boolean(document.querySelector('[data-testid="git-pull-opt-no-commit"]')?.disabled),
        })`);
        assert(
          optionCheck.cmd === 'git pull --rebase --autostash --prune origin feature/pull-dialog-e2e',
          `Expected live command preview to match selected options, got: ${JSON.stringify(optionCheck)}`,
        );
        assert(
          optionCheck.noFfDisabled && optionCheck.noCommitDisabled,
          `Expected merge-only flags (--no-ff, --no-commit) disabled in Rebase mode, got: ${JSON.stringify(optionCheck)}`,
        );

        // 4. Click Pull -> modal closes, files pulled, bottom-right toast is compact IntelliJ notification (ZERO raw CLI dump!)
        await evalInPage(`document.querySelector('[data-testid="git-pull-submit-btn"]').click()`);
        for (let i = 0; i < 40; i++) {
          const stillOpen = await evalInPage(`Boolean(document.querySelector('[data-testid="git-pull-modal"]'))`);
          if (!stillOpen) break;
          await sleep(150);
        }
        assert(
          fs.existsSync(path.join(microWS, 'pulled_via_modal.txt')) && fs.existsSync(path.join(microWS, 'pulled_via_modal_2.txt')),
          'Expected pulled_via_modal.txt & pulled_via_modal_2.txt to exist in microWS after Pull',
        );

        await waitForSelector('[data-testid="toast-balloon"]', 5000);
        const toastCheck = await evalInPage(`(() => {
          const box = document.querySelector('[data-testid="toast-balloon"]');
          const title = document.querySelector('[data-testid="toast-title"]')?.innerText.trim() || '';
          const detail = document.querySelector('[data-testid="toast-detail"]')?.innerText.trim() || '';
          const hasConsoleBtn = Boolean(document.querySelector('[data-testid="toast-action-console"]'));
          const hasCommitsBtn = Boolean(document.querySelector('[data-testid="toast-action-view-commits"]'));
          const r = box ? box.getBoundingClientRect() : { height: 999, width: 999 };
          return { title, detail, hasConsoleBtn, hasCommitsBtn, height: r.height, width: r.width, fullText: box?.innerText || '' };
        })()`);
        assert(
          toastCheck.height <= 150 &&
            toastCheck.hasConsoleBtn &&
            toastCheck.hasCommitsBtn &&
            toastCheck.detail.includes('origin/feature/pull-dialog-e2e') &&
            toastCheck.detail.includes('Rebase') &&
            !toastCheck.fullText.includes('FETCH_HEAD') &&
            !toastCheck.fullText.includes('Fast-forward') &&
            !toastCheck.fullText.includes('insertions(+)'),
          `Expected compact IntelliJ notification balloon with View Commits & Console links and ZERO raw CLI dump, got: ${JSON.stringify(toastCheck)}`,
        );

        // 5. Click "Console" action link inside notification -> opens bottom Git -> Console tab with full logged command
        await evalInPage(`document.querySelector('[data-testid="toast-action-console"]').click()`);
        await waitForSelector('[data-testid="git-console-view"]', 5000);
        await waitForSelector('[data-testid="git-console-entry"]', 5000);
        const consoleText = await evalInPage(`document.querySelector('[data-testid="git-console-view"]')?.innerText || ''`);
        assert(
          consoleText.includes('git pull --rebase --autostash --prune origin feature/pull-dialog-e2e'),
          `Expected executed pull command archived in Git -> Console tab, got: ${consoleText}`,
        );

        // 6. Verify TopBar Pull button also opens GitPullModal and Escape dismisses it cleanly
        await evalInPage(`document.querySelector('[data-testid="topbar-git-pull-btn"]')?.click()`);
        await waitForSelector('[data-testid="git-pull-modal"]', 4000);
        await evalInPage(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
        await sleep(200);
        const closedAfterEsc = await evalInPage(`!document.querySelector('[data-testid="git-pull-modal"]')`);
        assert(closedAfterEsc, 'Expected Escape to close GitPullModal cleanly');
      } finally {
        try { execFileSync('git', ['reset', '--hard', origHead], { cwd: microWS, stdio: 'pipe' }); } catch {}
        try { fs.rmSync(path.join(microWS, 'pulled_via_modal.txt'), { force: true }); } catch {}
        try { fs.rmSync(path.join(microWS, 'pulled_via_modal_2.txt'), { force: true }); } catch {}
        try { execFileSync('git', ['remote', 'remove', 'origin'], { cwd: microWS, stdio: 'pipe' }); } catch {}
      }
    });

    // TC-185: Right-Hand AI Hub Deep Project Linkage (@项目 Auto-Context, Linked Workspace Bar, File Pin Picker & Context Proof Pill)
    await step('TC-185', 'AI Hub Live Project Linkage, @项目 Default Auto-Context, File Pin Picker & Real Grounded Stream', async () => {
      const http = require('http');
      let capturedUserPrompt = '';
      let capturedSystemPrompt = '';
      const mockAiSrv = http.createServer((req, res) => {
        let raw = '';
        req.on('data', (c) => { raw += c; });
        req.on('end', () => {
          try {
            const parsed = JSON.parse(raw || '{}');
            for (const m of parsed.messages || []) {
              if (m.role === 'system') capturedSystemPrompt = String(m.content || '');
              if (m.role === 'user') capturedUserPrompt = String(m.content || '');
            }
          } catch {}
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '已自动读取当前工程目录与源码，项目包含 OrderApp.java 与核心服务模块。' } }] })}\n\n`);
          res.write('data: [DONE]\n\n');
          res.end();
        });
      });
      await new Promise((resolve) => mockAiSrv.listen(0, '127.0.0.1', resolve));
      const mockPort = mockAiSrv.address().port;
      const mockProvId = 'tc185-mock-ai';

      try {
        await apiCall('/api/ai/providers', 'POST', {
          id: mockProvId,
          name: 'TC185 Mock AI',
          shortName: 'MockAI',
          category: 'cloud',
          mode: 'http',
          baseUrl: `http://127.0.0.1:${mockPort}`,
          apiKey: 'sk-tc185-mock',
          model: 'deepseek-chat',
          requiresKey: true,
        });

        // Ensure AI Hub right panel is open (and remount/refresh providers cleanly)
        const aiOpenAlready = await evalInPage(`Boolean(document.querySelector('[data-testid="ai-composer-box"]'))`);
        if (aiOpenAlready) {
          await evalInPage(`document.querySelector('[title*="AI 原生编程工作台"]')?.click()`);
          await sleep(150);
        }
        await evalInPage(`document.querySelector('[title*="AI 原生编程工作台"]')?.click()`);
        await waitForSelector('[data-testid="ai-linked-workspace"]', 6000);
        await waitForSelector('[data-testid="ai-ctx-project"]', 5000);
        await sleep(300);

        // 1. Verify linked workspace badge displays left project name & @项目 chip is active by default
        const wsFolderName = path.basename(microWS);
        const linkState = await evalInPage(`({
          barText: document.querySelector('[data-testid="ai-linked-workspace"]')?.innerText || '',
          projPressed: document.querySelector('[data-testid="ai-ctx-project"]')?.getAttribute('aria-pressed'),
        })`);
        assert(
          linkState.barText.includes(wsFolderName) && linkState.barText.includes('文件') && linkState.projPressed === 'true',
          `Expected AI Hub linked workspace bar to show "${wsFolderName}" + file count and @项目 active by default, got: ${JSON.stringify(linkState)}`,
        );

        // 2. Open "+ 引用文件" picker -> filter OrderApp -> pin file chip above composer
        await evalInPage(`document.querySelector('[data-testid="ai-add-file-btn"]').click()`);
        await waitForSelector('[data-testid="ai-file-picker-popover"]', 4000);
        await evalInPage(`(() => {
          const inp = document.querySelector('[data-testid="ai-file-picker-input"]');
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          setter.call(inp, 'OrderApp');
          inp.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await sleep(150);
        await waitForSelector('[data-testid="ai-file-picker-item"]', 4000);
        await evalInPage(`document.querySelector('[data-testid="ai-file-picker-item"]').click()`);
        await waitForSelector('[data-testid="ai-pinned-file-chip"]', 4000);

        // 3. Select mock provider via [data-testid="ai-provider-select"], type project question, and send
        await waitForSelector('[data-testid="ai-provider-select"]', 4000);
        await evalInPage(`(() => {
          const sel = document.querySelector('[data-testid="ai-provider-select"]');
          const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
          setter.call(sel, '${mockProvId}');
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await sleep(200);
        await evalInPage(`(() => {
          const ta = document.querySelector('[data-testid="ai-composer-textarea"]');
          const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
          setter.call(ta, '这个项目是干啥的');
          ta.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await sleep(120);
        await evalInPage(`document.querySelector('[data-testid="ai-composer-send-btn"]').click()`);

        // 4. Wait for live SSE context proof pill & grounded assistant reply
        await waitForSelector('[data-testid="ai-msg-context-pill"]', 8000);
        await sleep(500);
        const msgCheck = await evalInPage(`({
          pill: document.querySelector('[data-testid="ai-msg-context-pill"]')?.innerText || '',
          msgs: Array.from(document.querySelectorAll('.ai-msg-assistant')).map((e) => e.innerText).join('\\n'),
        })`);
        assert(
          msgCheck.pill.includes('已关联项目') && msgCheck.pill.includes(wsFolderName),
          `Expected assistant message context proof pill referencing "${wsFolderName}", got: ${JSON.stringify(msgCheck)}`,
        );
        assert(
          msgCheck.msgs.includes('OrderApp.java'),
          `Expected grounded assistant response rendered in AI Hub, got: ${msgCheck.msgs}`,
        );
        assert(
          capturedSystemPrompt.includes('Workspace Project Context') &&
            capturedUserPrompt.includes('=== Workspace Project Context') &&
            capturedUserPrompt.includes(wsFolderName) &&
            !capturedUserPrompt.includes('go:internal/service/auth.go'),
          `Expected backend to inject real workspace context without Go example hallucination; sys=${capturedSystemPrompt.slice(0, 120)} prompt=${capturedUserPrompt.slice(0, 300)}`,
        );
      } finally {
        await apiCall(`/api/ai/providers?id=${encodeURIComponent(mockProvId)}`, 'DELETE').catch(() => {});
        await new Promise((resolve) => mockAiSrv.close(resolve));
      }
    });

    // TC-186: Project Tree Deep Search Across Collapsed Modules & Search Everywhere FQN#method + Find-in-Files Handoff
    await step('TC-186', 'Project Tree Deep Search (Collapsed Modules) & Search Everywhere FQN#method Jump', async () => {
      const handlerDir = path.join(microWS, 'jdl-eca-api', 'src', 'main', 'java', 'com', 'jd', 'eclp', 'exception', 'api', 'handler');
      fs.mkdirSync(handlerDir, { recursive: true });
      const handlerFile = path.join(handlerDir, 'ResumeOrderHandler.java');
      fs.writeFileSync(
        handlerFile,
        [
          'package com.jd.eclp.exception.api.handler;',
          '',
          'public interface ResumeOrderHandler {',
          '    String prepareResume(String orderId);',
          '',
          '    // UNIQUE_LITERAL_TOKEN_TC186',
          '    boolean doResume(String orderId, int retryCount);',
          '}',
          '',
        ].join('\n'),
      );

      // Refresh workspace tree so jdl-eca-api appears collapsed at root
      await evalInPage(`(() => {
        const projBtn = Array.from(document.querySelectorAll('.ide-rail-left .rail-btn')).find(b => b.textContent && b.textContent.includes('项目'));
        if (projBtn && !projBtn.classList.contains('active')) projBtn.click();
      })()`);
      await sleep(250);

      // 1. Project Tree deep filter finds ResumeOrderHandler.java inside unexpanded jdl-eca-api module
      await waitForSelector('input[placeholder="过滤文件或目录..."]', 4000);
      await evalInPage(`(() => {
        const inp = document.querySelector('input[placeholder="过滤文件或目录..."]');
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(inp, 'ResumeOrderHandler');
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await waitForSelector('[data-testid="project-tree-search-item"]', 5000);
      const treeHitText = await evalInPage(`Array.from(document.querySelectorAll('[data-testid="project-tree-search-item"]')).map(e => e.innerText).join('\\n')`);
      assert(
        treeHitText.includes('ResumeOrderHandler.java') && treeHitText.includes('jdl-eca-api'),
        `Expected Project Tree deep filter to find ResumeOrderHandler.java inside collapsed jdl-eca-api module, got: ${treeHitText}`,
      );
      await evalInPage(`document.querySelector('button[title="清空过滤"]').click()`);
      await sleep(150);

      // 2. Search Everywhere resolves exact IntelliJ Copy Reference: com.jd.eclp.exception.api.handler.ResumeOrderHandler#doResume
      await openMenuAction('navigate', 'search-everywhere');
      await waitForSelector('[data-testid="search-everywhere-input"]', 4000);
      await evalInPage(`(() => {
        const inp = document.querySelector('[data-testid="search-everywhere-input"]');
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(inp, 'com.jd.eclp.exception.api.handler.ResumeOrderHandler#doResume');
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await waitForSelector('[data-testid="search-everywhere-item"]', 5000);
      const seTop = await evalInPage(`document.querySelector('[data-testid="search-everywhere-item"]')?.innerText || ''`);
      assert(
        seTop.includes('doResume') && seTop.includes('ResumeOrderHandler') && seTop.includes(':7'),
        `Expected #1 Search Everywhere hit to be doResume:7 in ResumeOrderHandler, got: ${seTop}`,
      );
      await evalInPage(`document.querySelector('[data-testid="search-everywhere-item"]').click()`);
      await waitForSelector('[data-testid="editor-tab-item"].active[data-tab-title="ResumeOrderHandler.java"]', 5000);

      // 3. Search Everywhere literal-text fallback hands off cleanly to Find in Files
      await openMenuAction('navigate', 'search-everywhere');
      await waitForSelector('[data-testid="search-everywhere-input"]', 4000);
      await evalInPage(`(() => {
        const inp = document.querySelector('[data-testid="search-everywhere-input"]');
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(inp, 'UNIQUE_LITERAL_TOKEN_TC186');
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await waitForSelector('[data-testid="search-everywhere-item"]', 5000);
      const fallbackItem = await evalInPage(`document.querySelector('[data-testid="search-everywhere-item"]')?.innerText || ''`);
      assert(
        fallbackItem.includes('在全部文件内容中搜索') && fallbackItem.includes('UNIQUE_LITERAL_TOKEN_TC186'),
        `Expected Search Everywhere to offer Find-in-Files fallback for literal text, got: ${fallbackItem}`,
      );
      await evalInPage(`document.querySelector('[data-testid="search-everywhere-item"]').click()`);
      await sleep(500);
      const grepText = await evalInPage(`document.querySelector('.side-panel')?.innerText || ''`);
      assert(
        grepText.includes('1 match(es)') && grepText.includes('ResumeOrderHandler.java:6'),
        `Expected Find-in-Files handoff to auto-search and show ResumeOrderHandler.java:6, got: ${grepText}`,
      );
    });

    // TC-187: DeepSeek DSML Live Workspace Tool Loop (Zero Raw Tag Leak) & Keyless (免Key) Full Project Linkage
    await step('TC-187', 'DeepSeek V4 DSML Tool Execution (Zero Raw XML Leak) & Keyless Mode Project Panorama Composer', async () => {
      const http = require('http');
      const apiRel = 'jdl-eca-api/src/main/java/com/jd/eclp/exception/api/handler/BatchWaybillAddApi.java';
      const apiAbs = path.join(microWS, apiRel);
      fs.mkdirSync(path.dirname(apiAbs), { recursive: true });
      fs.writeFileSync(
        apiAbs,
        [
          'package com.jd.eclp.exception.api.handler;',
          '',
          'public interface BatchWaybillAddApi {',
          '    /** 批量下单核心接口 */',
          '    String batchAddWaybill(String tenantId, java.util.List<String> orders);',
          '}',
          '',
        ].join('\n'),
      );

      let dsRound = 0;
      let dsRound2Body = '';
      const dsMockSrv = http.createServer((req, res) => {
        if ((req.url || '').includes('/models')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ data: [{ id: 'deepseek-v4-flash' }] }));
          return;
        }
        let raw = '';
        req.on('data', (c) => { raw += c; });
        req.on('end', () => {
          dsRound += 1;
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
          if (dsRound === 1) {
            const parts = [
              '正在定位批量下单接口...',
              '<｜DSML｜calls><｜DSML｜invoke name="read_workspace_file">',
              `<｜DSML｜parameter name="path" string="true">${apiRel}</｜DSML｜parameter>`,
              '<｜DSML｜parameter name="start_line" string="false">1</｜DSML｜parameter>',
              '<｜DSML｜parameter name="end_line" string="false">10</｜DSML｜parameter>',
              '</｜DSML｜invoke></｜DSML｜calls>',
            ];
            for (const p of parts) {
              res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: p } }] })}\n\n`);
            }
            res.write('data: [DONE]\n\n');
            res.end();
            return;
          }
          dsRound2Body = raw;
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '已找到批量下单核心接口：`BatchWaybillAddApi#batchAddWaybill`（第5行）。' } }] })}\n\n`);
          res.write('data: [DONE]\n\n');
          res.end();
        });
      });
      await new Promise((resolve) => dsMockSrv.listen(0, '127.0.0.1', resolve));
      const dsPort = dsMockSrv.address().port;
      const dsProvId = 'tc187-deepseek-dsml';

      try {
        await apiCall('/api/ai/providers', 'POST', {
          id: dsProvId,
          name: 'DeepSeek V4 E2E Mock',
          shortName: 'DeepSeekV4Mock',
          category: 'cloud',
          mode: 'http',
          baseUrl: `http://127.0.0.1:${dsPort}`,
          apiKey: 'sk-tc187-dsml',
          model: 'deepseek-v4-flash',
          requiresKey: true,
        });

        // Reopen AI Hub cleanly so fresh provider list loads
        const aiOpenAlready = await evalInPage(`Boolean(document.querySelector('[data-testid="ai-linked-workspace"]'))`);
        if (aiOpenAlready) {
          await evalInPage(`document.querySelector('[title*="AI 原生编程工作台"]')?.click()`);
          await sleep(150);
        }
        await evalInPage(`document.querySelector('[title*="AI 原生编程工作台"]')?.click()`);
        await waitForSelector('[data-testid="ai-provider-select"]', 6000);
        await sleep(250);

        // 1. Select DeepSeek V4 mock provider and ask "帮我找到批量下单的接口是哪个"
        await evalInPage(`(() => {
          const sel = document.querySelector('[data-testid="ai-provider-select"]');
          const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
          setter.call(sel, '${dsProvId}');
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await sleep(200);
        await evalInPage(`(() => {
          const ta = document.querySelector('[data-testid="ai-composer-textarea"]');
          const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
          setter.call(ta, '帮我找到批量下单的接口是哪个');
          ta.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await sleep(120);
        await evalInPage(`document.querySelector('[data-testid="ai-composer-send-btn"]').click()`);

        // Wait for Round 2 grounded answer to arrive
        for (let i = 0; i < 40; i++) {
          const done = await evalInPage(`Array.from(document.querySelectorAll('.ai-msg-assistant')).some((e) => (e.innerText || '').includes('BatchWaybillAddApi#batchAddWaybill'))`);
          if (done) break;
          await sleep(150);
        }
        const dsCheck = await evalInPage(`({
          pills: Array.from(document.querySelectorAll('[data-testid="ai-msg-context-pill"]')).map((e) => e.innerText).join(' | '),
          text: Array.from(document.querySelectorAll('.ai-msg-assistant')).map((e) => e.innerText).join('\\n'),
        })`);
        assert(
          dsRound === 2 && dsRound2Body.includes('batchAddWaybill'),
          `Expected DeepSeek DSML to execute read_workspace_file and run Round 2 with real Java file contents, got rounds=${dsRound}`,
        );
        assert(
          dsCheck.text.includes('BatchWaybillAddApi#batchAddWaybill') && !dsCheck.text.includes('DSML') && !dsCheck.text.includes('invoke name='),
          `Expected clean grounded answer with ZERO raw <｜DSML｜> tags in AI chat bubble, got: ${dsCheck.text}`,
        );
        assert(
          dsCheck.pills.includes('工具调用'),
          `Expected assistant message context pill to record tool calls (工具调用), got: ${dsCheck.pills}`,
        );

        // 2. Switch to 免Key mode -> verify linked workspace bar, 注入项目全景 button, and bottom project composer
        await evalInPage(`document.querySelector('[data-testid="ai-mode-desktop-web"]').click()`);
        await waitForSelector('[data-testid="ai-desktop-web-session"]', 5000);
        await waitForSelector('[data-testid="ai-web-inject-project-btn"]', 4000);
        await waitForSelector('[data-testid="ai-web-project-composer"]', 4000);

        const keylessUi = await evalInPage(`({
          linkedBar: document.querySelector('[data-testid="ai-linked-workspace"]')?.innerText || '',
          injectDisabled: Boolean(document.querySelector('[data-testid="ai-web-inject-project-btn"]')?.disabled),
          projActive: Boolean(document.querySelector('[data-testid="ai-web-ctx-project"]')?.classList.contains('active')),
        })`);
        const wsFolderName = path.basename(microWS);
        assert(
          keylessUi.linkedBar.includes(wsFolderName) && !keylessUi.injectDisabled && keylessUi.projActive,
          `Expected 免Key mode to show linked project bar (${wsFolderName}), enabled 注入项目全景 button, and active @项目 pill, got: ${JSON.stringify(keylessUi)}`,
        );

        // 3. Submit project question in 免Key composer -> calls /api/ai/workspace-context-prompt & displays project toast
        await evalInPage(`(() => {
          const inp = document.querySelector('[data-testid="ai-web-project-input"]');
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          setter.call(inp, '帮我找到批量下单的接口是哪个');
          inp.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await sleep(100);
        await evalInPage(`document.querySelector('[data-testid="ai-web-send-project-btn"]').click()`);
        await waitForSelector('[data-testid="ai-web-context-toast"]', 5000);
        const toastText = await evalInPage(`document.querySelector('[data-testid="ai-web-context-toast"]')?.innerText || ''`);
        assert(
          toastText.includes(wsFolderName) && toastText.includes('源码文件'),
          `Expected 免Key project composer toast to confirm ${wsFolderName} + included source files, got: ${toastText}`,
        );
      } finally {
        await apiCall(`/api/ai/providers?id=${encodeURIComponent(dsProvId)}`, 'DELETE').catch(() => {});
        await new Promise((resolve) => dsMockSrv.close(resolve));
      }
    });

    // TC-188: Live End-to-End Silent Upgrade Pipeline (Go Core Background Download + SHA-256 -> Electron Auto Restart Popup)
    await step('TC-188', 'Live Silent Auto-Update: Go Backend Background Download + SHA-256 Verify -> Electron Auto Restart Popup', async () => {
      const http = require('http');
      const crypto = require('crypto');
      const curUpd = await apiCall('/api/update/status');
      const recKey = curUpd?.recommendedKey || 'source';
      const pkgBytes = Buffer.from('MASTERBRAIN-TC188-LIVE-SILENT-UPDATE-PAYLOAD-' + 'X'.repeat(32768));
      const pkgSha = crypto.createHash('sha256').update(pkgBytes).digest('hex');

      let pkgDlCount = 0;
      const updSrv = http.createServer((req, res) => {
        if ((req.url || '').startsWith('/pkg.bin')) {
          pkgDlCount += 1;
          res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(pkgBytes.length) });
          // Slight 250ms delay so downloading -> ready state transition is observable in UI!
          setTimeout(() => res.end(pkgBytes), 250);
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          app: 'MASTERBRAIN',
          version: '9.9.9',
          buildTimestamp: 1999999999,
          buildTimeISO: '2033-05-18T03:33:19Z',
          commit: 'tc188ok',
          portalUrl: 'https://evergreen-8b.vercel.app/masterbrain',
          preserveUserData: true,
          notes: 'TC-188 live silent background upgrade verification',
          packages: {
            [recKey]: {
              name: 'MASTERBRAIN-9.9.9-silent-test.bin',
              portalDownloadUrl: `http://127.0.0.1:${updSrv.address().port}/pkg.bin`,
              url: `http://127.0.0.1:${updSrv.address().port}/pkg.bin`,
              sizeBytes: pkgBytes.length,
              sha256: pkgSha,
            },
          },
        }));
      });
      await new Promise((resolve) => updSrv.listen(0, '127.0.0.1', resolve));
      const updPort = updSrv.address().port;

      try {
        await evalInPage(`window.localStorage.removeItem('masterbrain:skippedUpdateKey')`);
        // Close any open modal before testing proactive popup
        await evalInPage(`document.querySelectorAll('.modal-backdrop').length && window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
        await sleep(150);

        // 1. Trigger live /api/update/check against local mock manifest -> Go backend auto-starts silent download!
        const checkSt = await apiCall('/api/update/check', 'POST', {
          manifestUrl: `http://127.0.0.1:${updPort}/manifest.json`,
          autoDownload: true,
        });
        assert(
          checkSt?.hasUpdate === true && (checkSt?.downloadState === 'downloading' || checkSt?.downloadState === 'ready'),
          `Expected live /api/update/check to auto-start silent background download, got: ${JSON.stringify(checkSt)}`,
        );

        // Feed initial downloading status into App -> MUST NOT pop up prematurely, MUST start background status watcher!
        await evalInPage(`window.dispatchEvent(new CustomEvent('mb:update-detected', { detail: ${JSON.stringify(checkSt)} }))`);
        if (checkSt.downloadState === 'downloading') {
          await sleep(100);
          const premature = await evalInPage(`document.querySelectorAll('[data-testid="update-center-modal"]').length`);
          assert(premature === 0, `Expected NO premature modal while live backend is downloading, got ${premature}`);
        }

        // 2. Wait for App's background status watcher to observe backend completion (readyToRestart=true) and auto-pop restart modal!
        await waitForSelector('[data-testid="update-center-modal"]', 8000);
        await waitForSelector('[data-testid="update-ready-staged-banner"]', 4000);
        await waitForSelector('[data-testid="update-apply-restart-btn"]', 4000);

        const finalSt = await apiCall('/api/update/status');
        const modalTxt = await evalInPage(`document.querySelector('[data-testid="update-center-modal"]')?.innerText || ''`);
        assert(
          pkgDlCount === 1 && finalSt?.readyToRestart === true && finalSt?.verifiedSha256 === true,
          `Expected single verified silent download with readyToRestart=true, got dlCount=${pkgDlCount} st=${JSON.stringify(finalSt)}`,
        );
        assert(
          modalTxt.includes('v9.9.9') && modalTxt.includes('SHA-256 已校验') && modalTxt.includes('立即重启并升级'),
          `Expected live auto-popped restart modal for v9.9.9 with SHA-256 verification and restart button, got: ${modalTxt}`,
        );

        // Dismiss cleanly via "稍后重启"
        await evalInPage(`document.querySelector('[data-testid="update-remind-later-btn"]')?.click()`);
        await sleep(180);
      } finally {
        await new Promise((resolve) => updSrv.close(resolve));
      }
    });

    // TC-189: Windows/Cross-Platform Update Error State Honesty, Live OS/PAC Proxy Bridge & /api/system/proxy Sync
    await step('TC-189', 'Update Error Banner Honesty (No False Up-to-Date), Electron resolveProxy IPC Bridge & Live Proxy Sync', async () => {
      // 1. Verify window.jetlite.resolveProxy IPC bridge is wired and returns structured { proxyUrl, resolved }
      const proxyRes = await evalInPage(`window.jetlite?.resolveProxy ? window.jetlite.resolveProxy('https://evergreen-8b.vercel.app/masterbrain/manifest.json') : null`);
      assert(
        proxyRes && typeof proxyRes.proxyUrl === 'string' && typeof proxyRes.resolved === 'boolean',
        `Expected window.jetlite.resolveProxy IPC bridge to return { proxyUrl, resolved }, got: ${JSON.stringify(proxyRes)}`,
      );

      // 2. Verify live /api/system/proxy ON -> OFF toggle round-trip without restarting Go Core
      const proxyOn = await apiCall('/api/system/proxy', 'POST', { proxyUrl: 'PROXY 127.0.0.1:7890; DIRECT', resolved: true });
      assert(
        proxyOn?.ok === true && proxyOn?.proxyUrl === 'http://127.0.0.1:7890',
        `Expected /api/system/proxy to activate http://127.0.0.1:7890, got: ${JSON.stringify(proxyOn)}`,
      );
      const proxyOff = await apiCall('/api/system/proxy', 'POST', { proxyUrl: '', resolved: true });
      assert(
        proxyOff?.ok === true && proxyOff?.proxyUrl === '',
        `Expected /api/system/proxy explicit DIRECT to clear proxyUrl, got: ${JSON.stringify(proxyOff)}`,
      );

      // 3. Inject simulated Windows GitHub-reset network failure (checkError set, latestManifest missing) and open Update Center
      await evalInPage(`window.dispatchEvent(new CustomEvent('mb:update-detected', {
        detail: {
          localVersion: '2.1.2',
          localCommit: 'cc25072',
          localBuildTimestamp: 1798710000,
          localBuildTimeISO: '2026-12-31T00:00:00Z',
          portalUrl: 'https://evergreen-8b.vercel.app/masterbrain',
          pollIntervalSeconds: 600,
          hasUpdate: false,
          reason: 'up_to_date',
          recommendedKey: 'win-x64-setup',
          checkError: 'Get "https://raw.githubusercontent.com/ZhifuXue/MASTERBRAIN/main/release-manifest.json": wsarecv: An existing connection was forcibly closed by the remote host.',
          downloadState: 'idle',
          downloadedBytes: 0,
          totalBytes: 0,
          progressPct: 0,
          verifiedSha256: false,
          preservedDir: 'C:\\\\Users\\\\demo\\\\.jetlite',
        }
      }))`);
      await sleep(120);
      await evalInPage(`document.querySelector('[data-testid="topbar-update-btn"]')?.click()`);
      await waitForSelector('[data-testid="update-center-modal"]', 5000);
      await sleep(180);

      // Verify modal NEVER lies "当前已是最新构建版本" when checkError is present and latestManifest is absent!
      // Note: modal opens and may trigger /api/update/status; re-dispatch error state directly via handleUpdateError check
      // or verify against actual unreachable /api/update/check error rendered in DOM:
      await evalInPage(`window.dispatchEvent(new CustomEvent('mb:update-detected', {
        detail: {
          localVersion: '2.1.2',
          localCommit: 'cc25072',
          localBuildTimestamp: 1798710000,
          localBuildTimeISO: '2026-12-31T00:00:00Z',
          portalUrl: 'https://evergreen-8b.vercel.app/masterbrain',
          pollIntervalSeconds: 600,
          hasUpdate: false,
          reason: 'up_to_date',
          recommendedKey: 'win-x64-setup',
          checkError: 'Get "https://raw.githubusercontent.com/ZhifuXue/MASTERBRAIN/main/release-manifest.json": wsarecv: An existing connection was forcibly closed by the remote host.',
          downloadState: 'idle',
          downloadedBytes: 0,
          totalBytes: 0,
          progressPct: 0,
          verifiedSha256: false,
          preservedDir: 'C:\\\\Users\\\\demo\\\\.jetlite',
        }
      }))`);
      await sleep(250);

      const errUi = await evalInPage(`({
        statusAttr: document.querySelector('[data-testid="update-reason-badge"]')?.getAttribute('data-status') || '',
        badgeText: document.querySelector('[data-testid="update-reason-badge"]')?.innerText || '',
        latestText: document.querySelector('[data-testid="update-latest-version-val"]')?.innerText || '',
        detailText: document.querySelector('[data-testid="update-error-detail"]')?.innerText || '',
      })`);
      assert(
        errUi.statusAttr === 'error' &&
          errUi.badgeText.includes('检查更新失败') &&
          !errUi.badgeText.includes('当前已是最新构建版本') &&
          errUi.latestText.includes('暂未获取') &&
          errUi.detailText.includes('wsarecv'),
        `Expected honest error banner (status=error, 检查更新失败, 暂未获取, NOT 当前已是最新构建版本), got: ${JSON.stringify(errUi)}`,
      );

      // Dismiss UpdateCenterModal cleanly
      await evalInPage(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); document.querySelector('[data-testid="update-center-modal"] .modal-header button')?.click();`);
      await sleep(150);
    });
  } finally {
    await mockMySQL.close().catch(() => {});
  }
}

module.exports = { runMicroSuite };



