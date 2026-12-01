'use strict';
const { readFileSync } = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const vm = require('node:vm');
const { describe, it } = require('node:test');

const root = path.join(__dirname, '..');
const read = (p) => readFileSync(path.join(root, p), 'utf8');
const check = (f) => {
  const r = spawnSync(process.execPath, ['--check', path.join(root, f)], { encoding: 'utf8' });
  assert.equal(r.status, 0, `${f}: ${r.stderr || r.stdout}`);
};

describe('O pops out and returns to the tab', () => {
  it('parses the changed front-end modules', () => {
    for (const f of [
      'public/js/pip-hotkey.js',
      'public/js/app.js',
      'public/js/app-pip.js',
      'public/js/room/session.js',
      'public/js/room/room.js',
      'public/js/room/tools.js',
    ]) check(f);
  });

  it('bumps the service worker and cache-bust query', () => {
    assert.match(read('public/sw.js'), /VERSION = 'v115-2026-12-01'/);
    assert.match(read('public/index.html'), /app\.css\?v=101/);
    assert.match(read('public/index.html'), /app\.js\?v=101/);
  });

  it('registers a capture keydown for O, skips typing, and requests the window in the same turn', () => {
    const hot = read('public/js/pip-hotkey.js');
    assert.match(hot, /addEventListener\('keydown'/);
    assert.match(hot, /true\)/);
    assert.match(hot, /toLowerCase\(\) === 'o'/);
    assert.match(hot, /isComposing/);
    assert.match(hot, /keyCode === 229/);
    assert.match(hot, /tag === 'INPUT'/);
    assert.match(hot, /TEXTAREA/);
    assert.match(hot, /SELECT/);
    assert.match(hot, /isContentEditable/);
    assert.match(hot, /metaKey \|\| e\.ctrlKey \|\| e\.altKey/);
    assert.match(hot, /requestWindow/);
    assert.match(hot, /room\.popOutMeeting\('shortcut'\)/);
    assert.match(hot, /returnToMeeting\(pipDoc\)/);
    const app = read('public/js/app.js');
    assert.match(app, /installPipHotkey\(document\)/);
    assert.match(app, /id: 'popout'/);
    assert.match(app, /kbd: 'O'/);
    assert.match(app, /\['O', 'Pop out \/ back to tab'\]/);
  });

  it('routes O to an active meeting before the room is parked', () => {
    let keydown;
    let popOutReason;
    const doc = { addEventListener: (_, handler) => { keydown = handler; } };
    const room = { popOutMeeting: (reason) => { popOutReason = reason; } };
    const ctx = {
      isLiveMeeting: () => true,
      getLive: () => ({ room }),
      documentPictureInPicture: { requestWindow: () => assert.fail('Opened the Messages pop-out') },
    };
    const hotkey = read('public/js/pip-hotkey.js').replace(/^import .*$/gm, '').replace(/^export \{.*$/gm, '').replace(/^export /gm, '');
    vm.runInNewContext(hotkey, ctx);
    ctx.installPipHotkey(doc);
    keydown({ key: 'O', preventDefault() {}, stopPropagation() {} });
    assert.equal(popOutReason, 'shortcut');
    assert.match(read('public/js/room/room.js'), /this\.buildUi\(\);\s*trackLiveMeeting\(this\);/);
  });

  it('wires the room command and leaves O out of the room shortcut map', () => {
    const room = read('public/js/room/room.js');
    assert.match(room, /id: 'r-pip'[^]*kbd: 'O'/);
    assert.match(room, /popOutMeeting\(\)/);
    assert.match(room, /if \(k === 'o'\) return;/);
    assert.doesNotMatch(room, /map = \{[^}]*\bo:/);
    const tools = read('public/js/room/tools.js');
    assert.match(tools, /\['O', 'Pop out \/ back to tab'\]/);
    const session = read('public/js/room/session.js');
    assert.match(session, /installPipHotkey\(doc, \{ inPip: true \}\)/);
    const pip = read('public/js/app-pip.js');
    assert.match(pip, /export async function popOut\(existing\)/);
    assert.match(pip, /installPipHotkey\(win\.document, \{ inPip: true \}\)/);
  });
});
