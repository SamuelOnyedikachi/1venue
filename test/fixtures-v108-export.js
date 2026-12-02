'use strict';
// Richly formatted fixtures shaped like the platform editor's HTML / sheet JSON.
const DOC_HTML = [
  '<h1 style="text-align: center">Quarterly Review</h1>',
  '<p>Plain text, <strong>bold</strong>, <em>italic</em>, <u>underline</u>, <s>strike</s>, <span style="color: #dc2626">red text</span>, ',
  '<mark data-color="#fde68a" style="background-color: #fde68a; color: inherit">highlight</mark>, <span style="font-size: 24px">big text</span>, ',
  '<span style="font-family: Georgia">Georgia</span> and a <a href="https://1venue.example/docs">link</a>.</p>',
  '<p style="text-align: right">Right aligned paragraph</p>',
  '<h2>Lists</h2>',
  '<ul><li><p>Bullet one</p><ul><li><p>Nested bullet</p></li></ul></li><li><p>Bullet two</p></li></ul>',
  '<ol><li><p>First step</p></li><li><p>Second step</p></li></ol>',
  '<ul data-type="taskList"><li data-checked="true" data-type="taskItem"><label><input type="checkbox" checked="checked"><span></span></label><div><p>Done task</p></div></li><li data-checked="false" data-type="taskItem"><label><input type="checkbox"><span></span></label><div><p>Open task</p></div></li></ul>',
  '<h3>Table</h3>',
  '<table><tbody><tr><th colspan="1" rowspan="1"><p>Region</p></th><th colspan="1" rowspan="1"><p>Revenue</p></th></tr>',
  '<tr><td colspan="1" rowspan="1" style="background-color: #dcfce7"><p>Lagos</p></td><td colspan="1" rowspan="1"><p><strong>₦4.2M</strong></p></td></tr>',
  '<tr><td colspan="2" rowspan="1"><p>Merged footer</p></td></tr></tbody></table>',
  '<blockquote><p>A quoted insight.</p></blockquote>',
  '<img src="/img/slide-icons/alert-ef4444.svg" alt="alert">',
  '<div data-type="page-break" class="proj-page-break" contenteditable="false"><span class="proj-page-break-label">Page break</span></div>',
  '<h2>Second page</h2><p>After the break.</p><hr>',
].join('');

const SHEET_JSON = JSON.stringify({
  rows: 4, cols: 4,
  data: [['Item', 'Qty', 'Price', 'Note'], ['Rice', '12', '4500', 'A long description that should not be cut off in the export'], ['Beans', '3', '1200.5', ''], ['Total', '=SUM(B2:B3)', '', '']],
  styles: {
    A1: 'font-weight: bold; background-color: rgb(30, 58, 138); color: rgb(255, 255, 255); text-align: center;',
    B1: 'font-weight: bold; background-color: #1e3a8a; color: #ffffff;',
    A4: 'font-style: italic; text-decoration: underline; font-size: 14px;',
  },
  formats: { C2: 'cur:NGN', C3: 'cur:NGN' },
  borders: { A1: { bottom: { w: 2, color: '#16a34a', style: '2px solid #16a34a' } } },
  colWidths: { 3: 320 },
  merge: { A4: [1, 1] },
});

const SLIDES_HTML = require('../src/features/projects/templates').TEMPLATES['pitch-deck'].html
  + '<section data-type="slide" data-layout="title" class="proj-slide"><h1>Centered title</h1><p>Subtitle <strong>bold</strong></p></section>';

module.exports = { DOC_HTML, SHEET_JSON, SLIDES_HTML };
