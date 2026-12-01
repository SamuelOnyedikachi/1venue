'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const NOW = Date.parse('2026-11-29T08:00:00.000Z');

function sampleCommits() {
  return [
    { hash: 'aaaaaaaaaaaaaaaa', shortHash: 'aaaaaaa', message: 'Tighten spacing on the title bar', description: 'Stop the Public badge clipping long names', author: { name: 'Ada Lovelace', username: 'ada' }, createdAt: '2026-11-29T07:50:00.000Z' },
    { hash: 'bbbbbbbbbbbbbbbb', shortHash: 'bbbbbbb', message: 'Fix PDF export', description: 'Call PDFDocument.create before writing pages', author: { name: 'Grace Hopper', username: 'grace' }, createdAt: '2026-11-28T10:00:00.000Z' },
    { hash: 'cccccccccccccccc', shortHash: 'ccccccc', message: 'Seed sample projects', description: 'Event plan, minutes, and a proposal', author: { name: 'Alan Turing', username: 'alan' }, createdAt: '2026-11-27T12:00:00.000Z' },
    { hash: 'dddddddddddddddd', shortHash: 'ddddddd', message: 'Add media library', description: 'Upload to R2 and insert images', author: { name: 'Ada Lovelace', username: 'ada' }, createdAt: '2026-11-20T09:00:00.000Z' },
    { hash: 'eeeeeeeeeeeeeeee', shortHash: 'eeeeeee', message: 'Live cursors', description: 'Show presence avatars while editing', author: { name: 'Linus Torvalds', username: 'linus' }, createdAt: '2026-11-10T09:00:00.000Z' },
    { hash: 'ffffffffffffffff', shortHash: 'fffffff', message: 'First draft', description: 'Scaffold the editor shell', author: { name: 'Ada Lovelace', username: 'ada' }, createdAt: '2026-10-01T09:00:00.000Z' },
  ];
}

describe('out55 compare combobox', () => {
  it('keeps app versions at v106 / ?v=101', () => {
    assert.match(read('public/sw.js'), /VERSION = 'v115-2026-12-01'/);
    assert.match(read('public/index.html'), /name="app-version" content="v115-2026-12-01"/);
    assert.match(read('public/index.html'), /app\.js\?v=101/);
    assert.match(read('public/index.html'), /app\.css\?v=101/);
  });

  it('filters commits: empty query returns the last 5, and typing matches message, description, author, hash, and date', async () => {
    const { filterCommits, highlightParts, formatCommitLabel, matchesSpecial, dateSearchText } = await import('../public/js/lib/commit-search.js');
    const commits = sampleCommits();

    const empty = filterCommits(commits, '', { now: NOW });
    assert.equal(empty.items.length, 5);
    assert.equal(empty.items[0].shortHash, 'aaaaaaa');
    assert.equal(empty.items[4].shortHash, 'eeeeeee');
    assert.equal(empty.truncated, true);

    const byDesc = filterCommits(commits, 'Public badge', { now: NOW });
    assert.equal(byDesc.total, 1);
    assert.equal(byDesc.items[0].shortHash, 'aaaaaaa');

    const byAuthor = filterCommits(commits, 'hopper', { now: NOW });
    assert.equal(byAuthor.total, 1);
    assert.equal(byAuthor.items[0].message, 'Fix PDF export');

    const byHash = filterCommits(commits, 'ccccccc', { now: NOW });
    assert.equal(byHash.total, 1);
    assert.equal(byHash.items[0].message, 'Seed sample projects');

    const byIsoDate = filterCommits(commits, '2026-11-27', { now: NOW });
    assert.equal(byIsoDate.total, 1);
    assert.equal(byIsoDate.items[0].shortHash, 'ccccccc');

    const dateText = dateSearchText('2026-11-27T12:00:00.000Z', NOW);
    assert.match(dateText, /2026-11-27/);
    const monthToken = dateText.split(/\s+/).find((part) => /nov/i.test(part));
    if (monthToken) {
      const byMonth = filterCommits(commits, monthToken + ' 27', { now: NOW });
      assert.ok(byMonth.items.some((c) => c.shortHash === 'ccccccc'));
    }

    const byRel = filterCommits(commits, '22h', { now: NOW });
    assert.ok(byRel.items.some((c) => c.shortHash === 'bbbbbbb'));

    const hayDate = dateSearchText('2026-11-29T07:50:00.000Z', NOW);
    assert.match(hayDate, /10m/);

    const none = filterCommits(commits, 'xyzzy-not-a-commit', { now: NOW });
    assert.equal(none.total, 0);
    assert.equal(none.items.length, 0);

    const many = Array.from({ length: 40 }, (_, i) => ({
      hash: `f${String(i).padStart(15, '0')}`,
      shortHash: `f${String(i).padStart(6, '0')}`,
      message: `Note ${i}`,
      description: 'shared theme',
      author: { name: 'Ada' },
      createdAt: '2026-11-01T00:00:00.000Z',
    }));
    const capped = filterCommits(many, 'shared theme', { now: NOW, resultLimit: 20 });
    assert.equal(capped.items.length, 20);
    assert.equal(capped.total, 40);
    assert.equal(capped.truncated, true);

    const parts = highlightParts('Stop the Public badge clipping', 'public badge');
    const hits = parts.filter((p) => p.match).map((p) => p.text.toLowerCase());
    assert.deepEqual(hits, ['public', 'badge']);
    assert.equal(parts.map((p) => p.text).join(''), 'Stop the Public badge clipping');

    assert.equal(formatCommitLabel(commits[0]), 'Tighten spacing on the title bar (aaaaaaa)');
    assert.equal(matchesSpecial({ id: 'latest', label: 'Current / latest', keywords: ['current', 'latest', 'head'] }, ''), true);
    assert.equal(matchesSpecial({ id: 'latest', label: 'Current / latest', keywords: ['current', 'latest', 'head'] }, 'LATEST'), true);
    assert.equal(matchesSpecial({ id: 'working', label: 'Working copy', keywords: ['working', 'copy'] }, 'pdf'), false);
  });

  it('replaces native compare selects with a searchable combobox, swap control, and a disabled Compare button', () => {
    const page = read('public/js/pages/project.js');
    assert.match(page, /createCommitCombobox/);
    assert.match(page, /specialCompareOptions/);
    assert.match(page, /Compare from…/);
    assert.match(page, /Compare to…/);
    assert.doesNotMatch(page, /option', \{ value: '' \}, 'Compare from/);
    assert.doesNotMatch(page, /fromSel|toSel/);
    assert.match(page, /proj-compare-swap/);
    assert.match(page, /arrowLeftRight/);
    assert.match(page, /compareBtn\.disabled = !compareFrom \|\| !compareTo/);
    assert.match(page, /resolveCompareRef|compare\?from=/);
    assert.match(page, /commits\?limit=500/);

    const combo = read('public/js/pages/project-compare.js');
    assert.match(combo, /role: 'combobox'/);
    assert.match(combo, /role: 'listbox'/);
    assert.match(combo, /role: 'option'/);
    assert.match(combo, /aria-activedescendant/);
    assert.match(combo, /ArrowDown/);
    assert.match(combo, /Current \/ latest/);
    assert.match(combo, /Working copy/);
    assert.match(combo, /No matching commits/);
    assert.match(combo, /position = 'fixed'/);

    const css = read('public/css/src/20-pages/projects.css');
    assert.match(css, /\.proj-combo-field/);
    assert.match(css, /height: 38px/);
    assert.match(css, /\.proj-combo-list/);
    assert.match(css, /z-index: 96/);

    const data = read('src/features/projects/data.js');
    assert.match(data, /description: row\.description/);
    assert.match(data, /async function resolveCompareRef/);
    assert.match(data, /COMPARE_WORKING/);
    assert.match(data, /ILIKE \$3/);

    const routes = read('src/features/projects/routes.js');
    assert.match(routes, /resolveCompareRef/);
    assert.match(routes, /searchParams\.get\('q'\)/);
  });
});
