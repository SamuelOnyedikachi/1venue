'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

describe('out54: mobile project chrome, sheet trays, and Me footer icon', () => {
  it('puts back, title, badge, presence and a vertical kebab on line 1, and keeps Saved plus desktop actions on line 2', () => {
    const page = read('public/js/pages/project.js');
    assert.match(page, /class: 'proj-chrome-line1'/);
    assert.match(page, /class: 'proj-chrome-line2'/);
    assert.match(page, /class: 'icon-btn proj-more/);
    assert.match(page, /icon\('moreVertical'/);
    assert.match(page, /proj-more-v/);
    assert.match(page, /proj-more-mobile/);
    assert.match(page, /class: 'icon-btn proj-back'/);
    const line1 = page.slice(page.indexOf("class: 'proj-chrome-line1'"), page.indexOf("class: 'proj-chrome-line2'"));
    assert.match(line1, /backBtn/);
    assert.match(line1, /proj-title-row/);
    assert.match(line1, /presence/);
    assert.match(line1, /moreBtnMobile/);
    assert.doesNotMatch(line1, /histBtn|mediaBtn|exportBtn|commentsBtn/);
    const line2 = page.slice(page.indexOf("class: 'proj-chrome-line2'"), page.indexOf("class: 'proj-chrome' }, chromeLine1"));
    assert.match(line1, /chromeStatus/);
    assert.match(line1, /uncommittedSlot/);
    assert.match(line1, /chromeRight/);
    assert.doesNotMatch(line2, /chromeStatus/);
    assert.match(line2, /histBtn/);
    assert.match(line2, /mediaBtn/);
    assert.match(line2, /commentsBtn/);
    assert.match(line2, /shareBtn/);
    assert.match(line2, /exportBtn/);
    assert.match(line2, /moreBtn/);
    assert.match(page, /function mobileActionItems/);
    assert.match(page, /function openMoreMenu/);
    const css = read('public/css/src/20-pages/projects.css');
    assert.match(css, /@media \(max-width: 820px\)/);
    assert.match(css, /\.proj-chrome-line1[\s\S]{0,200}flex-wrap:\s*nowrap/);
    assert.match(css, /\.proj-chrome-line1 \.proj-title[\s\S]{0,280}text-overflow:\s*ellipsis/);
    assert.match(css, /\.proj-chrome-line1 \.proj-vis\s*\{\s*flex:\s*0 0 auto/);
    assert.match(css, /\.proj-chrome-line2 \.proj-action/);
    assert.match(css, /\.proj-more-mobile/);
    assert.match(css, /\.proj-side\s*\{\s*display:\s*none\s*!important/);
    assert.match(read('public/sw.js'), /VERSION = 'v115-2026-12-01'/);
    assert.match(read('public/index.html'), /app\.js\?v=101/);
    assert.match(read('public/index.html'), /app\.css\?v=101/);
  });

  it('opens History, Media, Comments and Share in the site sheet tray on mobile', () => {
    const page = read('public/js/pages/project.js');
    assert.match(page, /import \{[^}]*isMobile[^}]*\} from '\.\.\/ui\.js'/);
    assert.match(page, /function openMobileTray\(tab\)/);
    assert.match(page, /if \(isMobile\(\)\)/);
    assert.match(page, /sheet\(\{\s*title: meta\.title,\s*icon: meta\.icon,\s*group: 'content',\s*wide: true/s);
    assert.match(page, /function closeMobileSheet/);
    assert.match(page, /closeMobileSheet\(\)/);
    const ui = read('public/js/ui.js');
    assert.match(ui, /export function sheet\(/);
    assert.match(ui, /class: 'sheet'/);
    assert.match(ui, /class: 'grab sheet-grip'/);
    assert.match(ui, /swipeToClose\(el, close, \{ grip \}\)/);
    const modal = read('public/css/src/10-components/modals.css');
    assert.match(modal, /\.sheet\s*\{[^}]*max-height:\s*min\(88dvh/);
    assert.match(modal, /\.sheet\s*\{[^}]*padding-bottom:\s*var\(--safe-b\)/);
    assert.match(modal, /@keyframes sheetUp/);
  });

  it('uses a user icon with a Me label in the mobile footer, never an avatar', () => {
    const app = read('public/js/app.js');
    assert.match(app, /data-nav': '\/me'[\s\S]{0,160}icon\('user', \{ size: 22 \}\)[\s\S]{0,80}nav-lbl">Me/);
    assert.match(app, /meLink\.querySelector\('\.nav-ic'\)/);
    assert.match(app, /ic\.innerHTML = icon\('user', \{ size: 22 \}\)/);
    assert.match(app, /meLink\.querySelector\('\.nav-lbl'\)/);
    assert.doesNotMatch(app, /bottomnav[^\n]{0,200}avatar\(/);
    const shell = read('public/css/src/00-base/30-shell.css');
    assert.match(shell, /\.bottomnav a \.nav-ic\s*\{[^}]*width:\s*22px/);
    assert.match(shell, /\.bottomnav a \.nav-ic \.av\s*\{\s*display:\s*none/);
    assert.match(shell, /\.bottomnav a \.ic\s*\{[^}]*width:\s*22px/);
    assert.match(shell, /\.bottomnav a \.nav-lbl/);
  });
});
