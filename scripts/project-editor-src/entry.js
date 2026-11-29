import { Editor } from '@tiptap/core';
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
import { HocuspocusProvider } from '@hocuspocus/provider';
import { FontSize, PageBreak, CommentMark } from './extensions.js';

function cleanPasted(html) {
  return String(html || '')
    .replace(/<o:p>\s*<\/o:p>/gi, '')
    .replace(/<(meta|link|style|xml)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/\s(class|style|face|lang|align)="[^"]*"/gi, (m) => (/^ style="/.test(m) && /font-weight|font-style|text-align|color|background|font-size|font-family/.test(m) ? m : ''))
    .replace(/<\/?span[^>]*>/gi, (m) => (m.includes('data-comment-id') ? m : ''));
}

export function createProjectEditor(element, opts = {}) {
  const {
    token, documentName, canEdit = false, user = { name: 'You', color: '#2563eb' },
    html = '', placeholder = 'Start writing…', onUpdate, onReady, onStatus, onAwareness,
  } = opts;

  const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/collab`;
  // Read-only views must not bind Yjs as the document source: a viewer connection is
  // read-only, seed/first-open docs are often empty, and a failed /collab socket
  // would otherwise leave the editor blank. Show the saved HTML immediately, then
  // apply live updates from the Yjs document when it actually has content.
  const live = !!(token && documentName);
  const bindCollab = live && !!canEdit;
  let provider = null;
  if (live) {
    provider = new HocuspocusProvider({
      url,
      name: documentName,
      token,
      onStatus: ({ status }) => { if (onStatus) onStatus(status); },
      onAwarenessChange: ({ states }) => {
        if (!onAwareness) return;
        const people = [];
        for (const s of states || []) {
          const u = s.user || (s.state && s.state.user);
          if (u && u.name) people.push({ name: u.name, color: u.color || '#2563eb' });
        }
        onAwareness(people);
      },
    });
  }

  const extensions = [
    StarterKit.configure({
      history: provider ? false : true,
      heading: { levels: [1, 2, 3] },
    }),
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
  ];
  if (bindCollab && provider) {
    extensions.push(Collaboration.configure({ document: provider.document }));
    extensions.push(CollaborationCursor.configure({
      provider,
      user: { name: user.name || 'You', color: user.color || '#2563eb' },
    }));
  }

  const editor = new Editor({
    element,
    editable: !!canEdit,
    extensions,
    content: bindCollab ? undefined : (html || ''),
    editorProps: {
      attributes: { class: 'proj-doc ProseMirror', spellcheck: 'true' },
      transformPastedHTML: cleanPasted,
    },
    onUpdate: ({ editor: ed }) => {
      if (onUpdate) onUpdate({ html: ed.getHTML(), text: ed.getText(), words: ed.storage.characterCount.words(), chars: ed.storage.characterCount.characters() });
    },
    onCreate: ({ editor: ed }) => {
      if (onReady) onReady(ed);
      if (onUpdate) onUpdate({ html: ed.getHTML(), text: ed.getText(), words: ed.storage.characterCount.words(), chars: ed.storage.characterCount.characters() });
    },
  });

  const ydocHasContent = (ydoc) => {
    try { return !!(ydoc && ydoc.getXmlFragment('default') && ydoc.getXmlFragment('default').length); }
    catch (_) { return false; }
  };

  const htmlFromYdoc = (ydoc) => {
    if (!ydocHasContent(ydoc)) return '';
    const holder = document.createElement('div');
    let tmp = null;
    try {
      tmp = new Editor({
        element: holder,
        editable: false,
        extensions: [
          StarterKit.configure({ history: false, heading: { levels: [1, 2, 3] } }),
          Underline, Link, Image, TextAlign.configure({ types: ['heading', 'paragraph'] }),
          TextStyle, Color, FontFamily, FontSize, Highlight.configure({ multicolor: true }),
          Typography, Table.configure({ resizable: false }), TableRow, TableHeader, TableCell,
          TaskList, TaskItem.configure({ nested: true }), PageBreak, CommentMark,
          Collaboration.configure({ document: ydoc }),
        ],
        content: undefined,
      });
      return tmp.getHTML() || '';
    } catch (_) {
      return '';
    } finally {
      try { if (tmp) tmp.destroy(); } catch (_) {}
    }
  };

  const fillIfEmpty = () => {
    if (!html || !editor || !editor.isEmpty) return;
    editor.commands.setContent(html, false);
  };

  const applyLive = () => {
    if (!provider || bindCollab) return;
    const liveHtml = htmlFromYdoc(provider.document);
    if (liveHtml) editor.commands.setContent(liveHtml, false);
  };

  if (provider) {
    provider.on('synced', () => { if (bindCollab) fillIfEmpty(); else applyLive(); });
    provider.on('sync', () => { if (bindCollab) fillIfEmpty(); else applyLive(); });
    provider.on('authenticationFailed', fillIfEmpty);
    provider.on('close', fillIfEmpty);
    let liveTimer;
    provider.document.on('update', () => {
      if (bindCollab) return;
      clearTimeout(liveTimer);
      liveTimer = setTimeout(applyLive, 250);
    });
  }
  if (!bindCollab) fillIfEmpty();
  else setTimeout(fillIfEmpty, 2000);

  function destroy() {
    try { editor.destroy(); } catch (_) {}
    try { if (provider) provider.destroy(); } catch (_) {}
  }

  function setEditable(v) { editor.setEditable(!!v); }
  function setContent(nextHtml) { editor.commands.setContent(nextHtml || '', false); }
  function focus() { editor.commands.focus(); }
  function insertImage(src, alt = '') { editor.chain().focus().setImage({ src, alt }).run(); }
  function insertComment(id) {
    editor.chain().focus().setMark('comment', { id }).run();
  }
  function counts() {
    return { words: editor.storage.characterCount.words(), chars: editor.storage.characterCount.characters() };
  }

  return { editor, provider, destroy, setEditable, setContent, focus, insertImage, insertComment, counts };
}

export { FontSize, PageBreak, CommentMark };
