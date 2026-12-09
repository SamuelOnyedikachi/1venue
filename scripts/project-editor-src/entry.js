import { Editor } from '@tiptap/core';
import Document from '@tiptap/extension-document';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import Placeholder from '@tiptap/extension-placeholder';
import Link from '@tiptap/extension-link';
import Image from '@tiptap/extension-image';
import TextAlign from '@tiptap/extension-text-align';
import { TextStyle } from '@tiptap/extension-text-style';
import { Color } from '@tiptap/extension-color';
import Highlight from '@tiptap/extension-highlight';
import FontFamily from '@tiptap/extension-font-family';
import Typography from '@tiptap/extension-typography';
import { Table } from '@tiptap/extension-table';
import { TableRow } from '@tiptap/extension-table-row';
import { TableHeader } from '@tiptap/extension-table-header';
import { TableCell } from '@tiptap/extension-table-cell';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import CharacterCount from '@tiptap/extension-character-count';
import Collaboration from '@tiptap/extension-collaboration';
import CollaborationCursor from '@tiptap/extension-collaboration-cursor';
import { FontSize, PageBreak, CommentMark, Slide, SlideBoxAttrs, PagePagination, SheetEmbed } from './extensions.js';
import { ShapeObject } from './shape-node.js';
import { SteadyView } from './steady-view.js';
import { SHAPE_KINDS, SHAPE_ICONS, createShapeBox } from './shape-ui.js';
import { createCollabProvider } from './collab-client.js';
import { createProjectSheet } from './sheet.js';

function cleanPasted(html) {
  return String(html || '')
    .replace(/<o:p>\s*<\/o:p>/gi, '')
    .replace(/<(meta|link|style|xml)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/\s(class|style|face|lang|align)="[^"]*"/gi, (m) => (/^ style="/.test(m) && /font-weight|font-style|text-align|color|background|font-size|font-family/.test(m) ? m : ''))
    .replace(/<\/?span[^>]*>/gi, (m) => (m.includes('data-comment-id') ? m : ''));
}

function waitSynced(provider, ms = 8000) {
  return new Promise((resolve) => {
    if (provider && (provider.isSynced || provider.synced)) return resolve();
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(t);
      try { provider.off('synced', finish); } catch (_) {}
      try { provider.off('sync', finish); } catch (_) {}
      resolve();
    };
    const t = setTimeout(finish, ms);
    provider.on('synced', finish);
    provider.on('sync', finish);
  });
}

function peopleFromStates(states) {
  const people = [];
  const seen = new Set();
  for (const s of states || []) {
    const u = s.user || (s.state && s.state.user);
    if (!u || !u.name) continue;
    const id = u.id || u.userId || u.user_id || null;
    const key = id != null ? 'id:' + id : 'n:' + u.name + ':' + (u.avatarUrl || u.avatar || '');
    if (seen.has(key)) continue;
    seen.add(key);
    people.push({
      id,
      userId: id,
      name: u.name,
      color: u.color || '#2563eb',
      avatarUrl: u.avatarUrl || u.avatar || null,
    });
  }
  return people;
}

function showPlaceholder(element, html) {
  if (!element) return;
  const ph = document.createElement('div');
  ph.className = 'proj-doc ProseMirror proj-doc-placeholder';
  ph.innerHTML = html || '';
  element.replaceChildren(ph);
}

export async function createProjectEditor(element, opts = {}) {
  const {
    token, documentName, canEdit = false, user = { name: 'You', color: '#2563eb' },
    html = '', placeholder = 'Start writing…', onUpdate, onReady, onStatus, onAwareness,
    onStateless, onAuthenticationFailed, kind = 'doc', follow = false, embed = null,
  } = opts;
  const isSlides = kind === 'slides';

  const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/collab`;
  // Bind whenever we have a document name and a token (string or refresh fn).
  // Viewers stay read-only via the token's canEdit claim; they still sync.
  // Wait for the provider to sync, then mount — never setContent into a live doc.
  const bindCollab = !!(documentName && token);
  let provider = null;
  if (bindCollab) {
    showPlaceholder(element, html);
    provider = createCollabProvider({
      url,
      name: documentName,
      token,
      onStatus,
      onAwarenessChange: ({ states }) => {
        if (onAwareness) onAwareness(peopleFromStates(states));
      },
      onStateless,
      onAuthenticationFailed,
    });
    await waitSynced(provider);
    if (element) element.replaceChildren();
  }

  const extensions = [];
  if (isSlides) extensions.push(Document.extend({ content: 'slide+' }));
  extensions.push(
    StarterKit.configure({
      history: provider ? false : true,
      heading: { levels: [1, 2, 3] },
      document: isSlides ? false : undefined,
    }),
  );
  extensions.push(
    Underline,
    Placeholder.configure({ placeholder }),
    Link.configure({ openOnClick: false, autolink: true, HTMLAttributes: { rel: 'noopener noreferrer' } }),
    Image.configure({ inline: false, allowBase64: false }),
    TextAlign.configure({ types: ['heading', 'paragraph'] }),
    TextStyle,
    Color,
    FontFamily,
    FontSize,
    Highlight.configure({ multicolor: true }),
    Typography,
    Table.configure({ resizable: true }),
    TableRow,
    TableHeader,
    TableCell,
    TaskList,
    TaskItem.configure({ nested: true }),
    CharacterCount,
    PageBreak,
    CommentMark,
    SheetEmbed.configure({ embed: embed || {} }),
  );
  if (isSlides) extensions.push(Slide, SlideBoxAttrs);
  extensions.push(ShapeObject, SteadyView);
  // Docs render as Word-like pages (print layout); the plugin turns itself off in web layout.
  if (!isSlides) extensions.push(PagePagination);
  if (bindCollab && provider) {
    extensions.push(Collaboration.configure({ document: provider.document }));
    extensions.push(CollaborationCursor.configure({
      provider,
      user: {
        name: user.name || 'You',
        color: user.color || '#2563eb',
        avatarUrl: user.avatarUrl || user.avatar || null,
        id: user.id || user.userId || null,
      },
    }));
  }

  const editor = new Editor({
    element,
    editable: !!canEdit,
    extensions,
    content: bindCollab ? undefined : (html || ''),
    editorProps: {
      attributes: { class: 'proj-doc ProseMirror' + (isSlides ? ' proj-slides' : ''), spellcheck: 'true' },
      transformPastedHTML: cleanPasted,
    },
    onUpdate: ({ editor: ed, transaction }) => {
      const sync = transaction && (transaction.getMeta('y-sync') || transaction.getMeta('ySync'));
      const remote = !!(sync && sync.isChangeOrigin && !sync.isUndoRedoOperation);
      const local = !!(transaction && transaction.docChanged && !remote);
      if (onUpdate) onUpdate({ html: ed.getHTML(), text: ed.getText(), words: ed.storage.characterCount.words(), chars: ed.storage.characterCount.characters(), local });
    },
    onCreate: ({ editor: ed }) => {
      if (onReady) onReady(ed);
      if (onUpdate) onUpdate({ html: ed.getHTML(), text: ed.getText(), words: ed.storage.characterCount.words(), chars: ed.storage.characterCount.characters(), local: false });
    },
  });

  if (!bindCollab) {
    const hasText = (ed) => !!(ed && String(ed.getText() || '').replace(/\s+/g, '').length);
    const fillIfEmpty = () => {
      if (!html || !editor || hasText(editor)) return;
      editor.commands.setContent(html, false);
    };
    fillIfEmpty();
    queueMicrotask(fillIfEmpty);
    setTimeout(fillIfEmpty, 50);
  }

  function destroy() {
    try { editor.destroy(); } catch (_) {}
    try { if (provider) provider.destroy(); } catch (_) {}
  }

  function setEditable(v) { editor.setEditable(!!v); }
  function setContent(nextHtml) {
    // Never seed a live collaborative document from a snapshot on the client.
    if (bindCollab) return;
    editor.commands.setContent(nextHtml || '', false);
  }
  function focus() { editor.commands.focus(); }
  function insertImage(src, alt = '') { editor.chain().focus().setImage({ src, alt }).run(); }
  function insertShape(kindId) { return editor.chain().focus().insertShapeObject(kindId, { space: isSlides ? 'slide' : 'page' }).run(); }
  function insertComment(id) {
    editor.chain().focus().setMark('comment', { id }).run();
  }
  /** Take the comment underline off every range carrying this comment id (after the comment is deleted). */
  function removeComment(id) {
    if (!id || !canEdit) return 0;
    const type = editor.schema.marks.comment;
    if (!type) return 0;
    const { tr, doc } = editor.state;
    let n = 0;
    doc.descendants((node, pos) => {
      if (!node.isText) return;
      for (const m of node.marks) {
        if (m.type === type && String(m.attrs.id) === String(id)) { tr.removeMark(pos, pos + node.nodeSize, m); n += 1; }
      }
    });
    if (n) editor.view.dispatch(tr);
    return n;
  }
  function counts() {
    return { words: editor.storage.characterCount.words(), chars: editor.storage.characterCount.characters() };
  }
  function slideEls() {
    return element ? [...element.querySelectorAll('.proj-slide, section[data-type="slide"]')] : [];
  }
  function slideCount() { return slideEls().length; }
  function insertSlide(layout) {
    editor.chain().focus().insertSlide(layout || 'title-body').run();
    requestAnimationFrame(() => {
      const { $from } = editor.state.selection;
      let depth = $from.depth;
      while (depth > 0 && $from.node(depth).type.name !== 'slide') depth -= 1;
      if (!depth) return;
      try {
        const el = editor.view.nodeDOM($from.before(depth));
        if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } catch (_) {}
    });
  }
  function setSlideLayout(layout) { editor.chain().focus().setSlideLayout(layout).run(); }

  function sendStateless(payload) {
    if (provider && typeof provider.sendStateless === 'function') provider.sendStateless(payload);
  }

  return { editor, provider, destroy, setEditable, setContent, focus, insertImage, insertShape, insertComment, removeComment, sendStateless, counts, slideEls, slideCount, insertSlide, setSlideLayout, kind: isSlides ? 'slides' : 'doc' };
}

export { FontSize, PageBreak, CommentMark, Slide, SlideBoxAttrs, PagePagination, SheetEmbed, ShapeObject, SHAPE_KINDS, SHAPE_ICONS, createShapeBox };
export { PAGE_GAP, hostPageDims, paginate } from './extensions.js';
export { SIZES as PAGE_SIZES, SIZE_ORDER as PAGE_SIZE_ORDER, MARGINS as PAGE_MARGINS, MARGIN_ORDER as PAGE_MARGIN_ORDER, normalize as normalizePageSetup, dims as pageDims, describe as describePageSetup, toUnit as pageToUnit, fromUnit as pageFromUnit, planPages } from '../../src/features/projects/page-setup.js';

export { createProjectSheet };

export { subscribeWorkbook } from './sheet-live.js';
export { asWorkbook } from './sheet-book.js';
