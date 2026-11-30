// Meeting share of a project: open or close the in-meeting project pane.
import { onMessage } from '/js/room/registry.js';

onMessage('project-share', (R, m) => {
  R.projectShare = m.share || null;
  if (R.renderProjectShare) R.renderProjectShare();
});

onMessage('project-share-end', (R) => {
  R.projectShare = null;
  if (R.renderProjectShare) R.renderProjectShare();
});

onMessage('project-share-present', (R, m) => {
  if (R.projectShare) R.projectShare.presentIndex = m.presentIndex;
  else if (m.share) R.projectShare = m.share;
  if (R._projectShareFrame && R._projectShareFrame.contentWindow) {
    try { R._projectShareFrame.contentWindow.postMessage({ type: 'project-present-goto', index: m.presentIndex || 0 }, location.origin); } catch (_) {}
  }
});
