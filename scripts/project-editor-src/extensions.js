import { Extension, Mark, Node, mergeAttributes } from '@tiptap/core';

export const FontSize = Extension.create({
  name: 'fontSize',
  addOptions() { return { types: ['textStyle'] }; },
  addGlobalAttributes() {
    return [{
      types: this.options.types,
      attributes: {
        fontSize: {
          default: null,
          parseHTML: (el) => el.style.fontSize || null,
          renderHTML: (attrs) => (attrs.fontSize ? { style: `font-size: ${attrs.fontSize}` } : {}),
        },
      },
    }];
  },
  addCommands() {
    return {
      setFontSize: (size) => ({ chain }) => chain().setMark('textStyle', { fontSize: size }).run(),
      unsetFontSize: () => ({ chain }) => chain().setMark('textStyle', { fontSize: null }).removeEmptyTextStyle().run(),
    };
  },
});

export const PageBreak = Node.create({
  name: 'pageBreak',
  group: 'block',
  atom: true,
  parseHTML() { return [{ tag: 'div[data-type="page-break"]' }, { tag: 'div.proj-page-break' }]; },
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'page-break', class: 'proj-page-break', contenteditable: 'false' }), ['span', { class: 'proj-page-break-label' }, 'Page break']];
  },
  addCommands() {
    return {
      setPageBreak: () => ({ commands }) => commands.insertContent({ type: this.name }),
    };
  },
});

export const CommentMark = Mark.create({
  name: 'comment',
  excludes: '',
  inclusive: false,
  addAttributes() {
    return {
      id: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-comment-id'),
        renderHTML: (attrs) => (attrs.id ? { 'data-comment-id': attrs.id } : {}),
      },
    };
  },
  parseHTML() { return [{ tag: 'span[data-comment-id]' }]; },
  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { class: 'proj-comment-mark' }), 0];
  },
});


export const Slide = Node.create({
  name: 'slide',
  group: 'block',
  content: 'block+',
  defining: true,
  isolating: true,
  addAttributes() {
    return {
      layout: {
        default: 'title-body',
        parseHTML: (el) => el.getAttribute('data-layout') || 'title-body',
        renderHTML: (attrs) => ({ 'data-layout': attrs.layout || 'title-body' }),
      },
    };
  },
  parseHTML() { return [{ tag: 'section[data-type="slide"]' }, { tag: 'div.proj-slide' }]; },
  renderHTML({ HTMLAttributes }) {
    return ['section', mergeAttributes(HTMLAttributes, { 'data-type': 'slide', class: 'proj-slide' }), 0];
  },
  addCommands() {
    return {
      setSlideLayout: (layout) => ({ commands }) => commands.updateAttributes(this.name, { layout }),
      insertSlide: (layout = 'title-body') => ({ commands, state }) => {
        const atEnd = state.selection.to >= state.doc.content.size - 2;
        return commands.insertContentAt(atEnd ? state.doc.content.size : state.selection.to, {
          type: this.name,
          attrs: { layout },
          content: [
            { type: 'heading', attrs: { level: layout === 'title' ? 1 : 2 } },
            { type: 'paragraph' },
          ],
        });
      },
    };
  },
});
